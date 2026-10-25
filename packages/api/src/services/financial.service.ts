import type { ApplyAdvanceInput, IssueRefundInput } from '@alacak-takip/shared';
import { Role, type Prisma } from '@prisma/client';

import { prisma } from '../db.js';
import { events, type DomainEvent } from '../events/events.js';
import type { TraceContext } from '../middlewares/traceContext.js';
import type { AuthContext } from '../security/authContext.js';
import { DomainError, ForbiddenError, NotFoundError } from '../security/errors.js';
import { writeAuditLog } from './audit.service.js';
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
      
      
      await tx.$queryRaw`SELECT id FROM "CustomerAdvance" WHERE "customerId" = ${input.customerId}::uuid AND "voidedAt" IS NULL FOR UPDATE`;

      const file = await tx.receivableFile.findUnique({ where: { id: input.fileId } });
      if (!file || file.customerId !== input.customerId) {
        throw new NotFoundError('Receivable file not found for this customer');
      }
      
      
      
      await assertFileInScope(tx, auth, input.fileId);

      const advances = await tx.customerAdvance.findMany({
        
        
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
      
      
      
      await lockFileForFinancialMutation(tx, input.fileId);
      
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
