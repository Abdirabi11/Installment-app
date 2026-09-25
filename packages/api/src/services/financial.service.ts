import type { ApplyAdvanceInput, IssueRefundInput } from '@alacak-takip/shared';
import { allocate, type InstallmentSnapshot } from '@alacak-takip/domain';
import { Role, type Prisma } from '@prisma/client';

import { prisma } from '../db.js';
import { events, type DomainEvent } from '../events/events.js';
import type { TraceContext } from '../middlewares/traceContext.js';
import type { AuthContext } from '../security/authContext.js';
import { DomainError, ForbiddenError, NotFoundError } from '../security/errors.js';
import { writeAuditLog } from './audit.service.js';
import { lockFileForFinancialMutation, recomputeInstallmentsAndFile } from './collection.service.js';
import { assertFileInScope } from './scopeGuard.js';
import { toLocalDate } from './localDate.util.js';
import { decimalToMinorUnits, minorUnitsToDecimal } from './money.util.js';
import { generateReceiptNo } from './sequence.util.js';

const assertFinancialAccess = (auth: AuthContext): void => {
  if (auth.role === Role.SYSTEM_ADMIN) {
    throw new ForbiddenError('SYSTEM_ADMIN has no financial/customer data access');
  }
};

type PendingEvent = {
  domainEvent: DomainEvent;
  aggregateId: string;
  requestId: string | undefined;
};

const persistAndEmitEvent = async (event: PendingEvent): Promise<void> => {
  await prisma.domainEventLog.create({
    data: {
      eventType: event.domainEvent.type,
      aggregateId: event.aggregateId,
      payload: event.domainEvent.payload as Prisma.InputJsonValue,
      ...(event.requestId !== undefined ? { requestId: event.requestId } : {}),
    },
  });
  events.emit(event.domainEvent);
};

export type RefundDto = {
  id: string;
  fileId: string;
  customerId: string;
  amount: string;
  currency: string;
  refundedAt: Date;
  reason: string;
  method: string;
};

// §13.2 (Issue refund, PERM+2FA REFUND_ISSUE) / §11 event catalogue
// (RefundIssued). Draws down the customer's available CustomerAdvance
// balance — the only claimable-balance mechanism the schema supports (see
// collection.service.ts's createAdvanceFromRemainder, which is what feeds
// this pool from both ADVANCE and REFUND remainder dispositions).
export const issueRefund = async (
  auth: AuthContext,
  input: IssueRefundInput,
  trace: TraceContext | undefined,
  meta: { ip: string | null; userAgent: string | null },
  now: Date,
): Promise<RefundDto> => {
  assertFinancialAccess(auth);

  const result = await prisma.$transaction(
    async (tx) => {
      // Serialise concurrent refunds/advance-applications against the same
      // customer's advance pool.
      await tx.$queryRaw`SELECT id FROM "CustomerAdvance" WHERE "customerId" = ${input.customerId}::uuid FOR UPDATE`;

      const file = await tx.receivableFile.findUnique({ where: { id: input.fileId } });
      if (!file || file.customerId !== input.customerId) {
        throw new NotFoundError('Receivable file not found for this customer');
      }
      // §13.1. ISSUE_REFUND is ACCOUNTING/GENERAL_MANAGER only today — both
      // all-branch — so this never denies yet; it is here so the rule holds
      // if the operation matrix ever grants a branch-scoped role.
      await assertFileInScope(tx, auth, input.fileId);

      const advances = await tx.customerAdvance.findMany({
        where: { customerId: input.customerId, currency: input.currency },
        orderBy: { createdAt: 'asc' },
      });
      const available = advances.reduce((sum, a) => sum + (decimalToMinorUnits(a.amount) - decimalToMinorUnits(a.usedAmount)), 0n);
      if (input.amount > available) {
        throw new DomainError(
          'INSUFFICIENT_ADVANCE_BALANCE',
          `Requested refund of ${input.amount} exceeds available balance of ${available}`,
        );
      }

      // Draw down oldest advances first (FIFO).
      let remaining = input.amount;
      for (const advance of advances) {
        if (remaining <= 0n) break;
        const advanceAvailable = decimalToMinorUnits(advance.amount) - decimalToMinorUnits(advance.usedAmount);
        if (advanceAvailable <= 0n) continue;
        const draw = remaining < advanceAvailable ? remaining : advanceAvailable;
        await tx.customerAdvance.update({
          where: { id: advance.id },
          data: { usedAmount: minorUnitsToDecimal(decimalToMinorUnits(advance.usedAmount) + draw) },
        });
        remaining -= draw;
      }

      const refund = await tx.refund.create({
        data: {
          fileId: input.fileId,
          customerId: input.customerId,
          amount: minorUnitsToDecimal(input.amount),
          currency: input.currency,
          refundedAt: now,
          reason: input.reason,
          method: input.method,
          approvedById: auth.userId,
          createdById: auth.userId,
          ...(input.accountId !== undefined ? { accountId: input.accountId } : {}),
          ...(input.documentId !== undefined ? { documentId: input.documentId } : {}),
        },
      });

      await tx.ledgerEntry.create({
        data: {
          customerId: input.customerId,
          fileId: input.fileId,
          entryDate: now,
          entryType: 'REFUND',
          debit: minorUnitsToDecimal(input.amount),
          currency: input.currency,
          description: `Refund: ${input.reason}`,
          sourceType: 'Refund',
          sourceId: refund.id,
        },
      });

      await writeAuditLog(tx, trace, {
        userId: auth.userId,
        action: 'refund.issue',
        entityType: 'Refund',
        entityId: refund.id,
        newValue: {
          fileId: input.fileId,
          customerId: input.customerId,
          amount: input.amount.toString(),
          currency: input.currency,
          reason: input.reason,
        },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });

      const pendingEvent: PendingEvent = {
        domainEvent: {
          type: 'RefundIssued',
          payload: { refundId: refund.id, fileId: input.fileId, amount: input.amount.toString() },
        },
        aggregateId: refund.id,
        requestId: trace?.requestId,
      };

      const dto: RefundDto = {
        id: refund.id,
        fileId: refund.fileId,
        customerId: refund.customerId,
        amount: input.amount.toString(),
        currency: refund.currency,
        refundedAt: refund.refundedAt,
        reason: refund.reason,
        method: refund.method,
      };

      return { dto, pendingEvent };
    },
    { isolationLevel: 'ReadCommitted', timeout: 10_000 },
  );

  await persistAndEmitEvent(result.pendingEvent);
  return result.dto;
};

export type ApplyAdvanceDto = {
  collectionId: string;
  advanceId: string;
  fileId: string;
  appliedAmount: string;
  unappliedRemainder: string;
  allocations: Array<{ installmentId: string; amount: string }>;
};

// Applies a stored CustomerAdvance to an open file's installments, via the
// same pure allocate() engine collection posting uses. CollectionAllocation
// rows require a real Collection row to attach to (the schema has no
// alternative), so this records the application as a Collection whose
// funding source is the advance rather than fresh cash — see the doc
// comment on this file's issueRefund for the same schema constraint.
export const applyAdvance = async (
  auth: AuthContext,
  input: ApplyAdvanceInput,
  trace: TraceContext | undefined,
  meta: { ip: string | null; userAgent: string | null },
  now: Date,
): Promise<ApplyAdvanceDto> => {
  assertFinancialAccess(auth);

  return prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM "CustomerAdvance" WHERE id = ${input.advanceId}::uuid FOR UPDATE`;

      const advance = await tx.customerAdvance.findUnique({ where: { id: input.advanceId } });
      if (!advance) {
        throw new NotFoundError('Customer advance not found');
      }
      const available = decimalToMinorUnits(advance.amount) - decimalToMinorUnits(advance.usedAmount);
      if (input.amount > available) {
        throw new DomainError(
          'INSUFFICIENT_ADVANCE_BALANCE',
          `Requested application of ${input.amount} exceeds available balance of ${available}`,
        );
      }

      // File → plan, the same order as posting and cancellation (both of
      // which this races, since recomputeInstallmentsAndFile writes the file
      // row) — see lockFileForFinancialMutation.
      await lockFileForFinancialMutation(tx, input.fileId);
      // §13.1 — after the lock, so the scope checked is the scope that commits.
      await assertFileInScope(tx, auth, input.fileId);

      const file = await tx.receivableFile.findUnique({ where: { id: input.fileId } });
      if (!file) {
        throw new NotFoundError('Receivable file not found');
      }
      if (file.customerId !== advance.customerId) {
        throw new DomainError('ADVANCE_CUSTOMER_MISMATCH', 'The advance does not belong to this file\'s customer');
      }
      if (file.status !== 'ACTIVE') {
        throw new DomainError('FILE_NOT_ACTIVE', 'An advance can only be applied to an ACTIVE file');
      }

      const plan = await tx.installmentPlan.findFirst({
        where: { fileId: input.fileId, status: 'ACTIVE' },
        include: { installments: { orderBy: { seq: 'asc' } } },
      });
      if (!plan) {
        throw new DomainError('NO_ACTIVE_PLAN', 'File has no ACTIVE installment plan');
      }

      const snapshot: InstallmentSnapshot[] = plan.installments.map((i) => ({
        id: i.id,
        seq: i.seq,
        dueDate: toLocalDate(i.dueDate),
        amount: decimalToMinorUnits(i.amount),
        paidAmount: decimalToMinorUnits(i.paidAmount),
      }));
      const today = toLocalDate(now);

      const allocationResult = allocate(input.amount, snapshot, { kind: 'AUTO' }, today);
      if (!allocationResult.ok) {
        throw new DomainError(allocationResult.error.code, allocationResult.error.message);
      }
      const { allocations, remainder } = allocationResult.value;
      // Only draw down what was actually applied — any remainder (the
      // advance exceeded total open debt) simply stays available in the
      // advance rather than forcing a disposition decision here.
      const appliedAmount = input.amount - remainder;

      const receiptNo = await generateReceiptNo(tx, now);
      const collection = await tx.collection.create({
        data: {
          receiptNo,
          fileId: input.fileId,
          customerId: file.customerId,
          amount: minorUnitsToDecimal(appliedAmount),
          currency: advance.currency,
          paidAt: now,
          method: 'OTHER',
          isDownPayment: false,
          description: `Applied from customer advance ${input.advanceId}`,
          createdById: auth.userId,
        },
      });

      if (allocations.length > 0) {
        await tx.collectionAllocation.createMany({
          data: allocations.map((a) => ({
            collectionId: collection.id,
            installmentId: a.installmentId,
            amount: minorUnitsToDecimal(a.amount),
          })),
        });
      }

      await tx.customerAdvance.update({
        where: { id: input.advanceId },
        data: { usedAmount: minorUnitsToDecimal(decimalToMinorUnits(advance.usedAmount) + appliedAmount) },
      });

      await tx.ledgerEntry.create({
        data: {
          customerId: file.customerId,
          fileId: input.fileId,
          entryDate: now,
          entryType: 'ADVANCE_APPLIED',
          credit: minorUnitsToDecimal(appliedAmount),
          currency: advance.currency,
          description: `Advance ${input.advanceId} applied to file`,
          sourceType: 'CustomerAdvance',
          sourceId: input.advanceId,
        },
      });

      if (appliedAmount > 0n) {
        await recomputeInstallmentsAndFile(tx, {
          fileId: input.fileId,
          planId: plan.id,
          deltas: allocations.map((a) => ({ installmentId: a.installmentId, delta: a.amount })),
          effectiveDate: now,
          today,
          allowFileReopen: false,
        });
      }

      await writeAuditLog(tx, trace, {
        userId: auth.userId,
        action: 'advance.apply',
        entityType: 'CustomerAdvance',
        entityId: input.advanceId,
        newValue: {
          fileId: input.fileId,
          collectionId: collection.id,
          appliedAmount: appliedAmount.toString(),
          allocations: allocations.map((a) => ({ installmentId: a.installmentId, amount: a.amount.toString() })),
        },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });

      return {
        collectionId: collection.id,
        advanceId: input.advanceId,
        fileId: input.fileId,
        appliedAmount: appliedAmount.toString(),
        unappliedRemainder: remainder.toString(),
        allocations: allocations.map((a) => ({ installmentId: a.installmentId, amount: a.amount.toString() })),
      };
    },
    { isolationLevel: 'ReadCommitted', timeout: 10_000 },
  );
};
