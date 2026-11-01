import type { ApplyAdvanceInput, IssueRefundInput } from '@alacak-takip/shared';
import { Role, type Prisma } from '@prisma/client';

import { prisma } from '../db.js';
import { events, type DomainEvent } from '../events/events.js';
import type { TraceContext } from '../middlewares/traceContext.js';
import type { AuthContext } from '../security/authContext.js';
import { DomainError, ForbiddenError, NotFoundError } from '../security/errors.js';
import { writeAuditLog } from './audit.service.js';
import { authorizeOperation } from './authorization.service.js';
import { applyAdvanceToFile, lockFileForFinancialMutation } from './collection.service.js';
import { assertFileInScope } from './scopeGuard.js';
import { decimalToMinorUnits, minorUnitsToDecimal } from './money.util.js';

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

// §13.2 (Issue refund, PERM REFUND_ISSUE) / §11 event catalogue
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
  // ISSUE_REFUND + the REFUND_ISSUE grant, as at the route (defence in depth).
  await authorizeOperation(auth, 'ISSUE_REFUND', meta, now);

  const result = await prisma.$transaction(
    async (tx) => {
      // Serialise concurrent refunds/advance-applications against the same
      // customer's advance pool.
      await tx.$queryRaw`SELECT id FROM "CustomerAdvance" WHERE "customerId" = ${input.customerId}::uuid AND "voidedAt" IS NULL FOR UPDATE`;

      const file = await tx.receivableFile.findUnique({ where: { id: input.fileId } });
      if (!file || file.customerId !== input.customerId) {
        throw new NotFoundError('Receivable file not found for this customer');
      }
      // §13.1. ISSUE_REFUND is ACCOUNTING/GENERAL_MANAGER only today — both
      // all-branch — so this never denies yet; it is here so the rule holds
      // if the operation matrix ever grants a branch-scoped role.
      await assertFileInScope(tx, auth, input.fileId);

      const advances = await tx.customerAdvance.findMany({
        // Voided advances (their source payment was cancelled) are not money
        // the customer has; they are never refunded.
        where: { customerId: input.customerId, currency: input.currency, voidedAt: null },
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
  // APPLY_ADVANCE (ACCOUNTING / GENERAL_MANAGER), as at the route.
  await authorizeOperation(auth, 'APPLY_ADVANCE', meta, now);

  return prisma.$transaction(
    async (tx) => {
      // Lock order is the global one — file → plan → (collection) → advance —
      // shared with posting and cancellation, which locks an advance only
      // after the file and collection it came from.
      await lockFileForFinancialMutation(tx, input.fileId);
      // §13.1 — after the lock, so the scope checked is the scope that commits.
      await assertFileInScope(tx, auth, input.fileId);
      await tx.$queryRaw`SELECT id FROM "CustomerAdvance" WHERE id = ${input.advanceId}::uuid FOR UPDATE`;

      const applied = await applyAdvanceToFile(tx, {
        auth,
        advanceId: input.advanceId,
        fileId: input.fileId,
        amount: input.amount,
        now,
        trace,
        meta,
      });

      return {
        collectionId: applied.collectionId,
        advanceId: input.advanceId,
        fileId: input.fileId,
        appliedAmount: applied.appliedAmount.toString(),
        unappliedRemainder: applied.unappliedRemainder.toString(),
        allocations: applied.allocations.map((a) => ({ installmentId: a.installmentId, amount: a.amount.toString() })),
      };
    },
    { isolationLevel: 'ReadCommitted', timeout: 10_000 },
  );
};
