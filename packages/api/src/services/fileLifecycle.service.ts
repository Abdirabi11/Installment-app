import { checkTransition, fileTransitions } from '@alacak-takip/domain';
import type { CancelFileInput } from '@alacak-takip/shared';
import { Permission, Role, type Prisma } from '@prisma/client';

import { prisma } from '../db.js';
import { events, type DomainEvent } from '../events/events.js';
import type { TraceContext } from '../middlewares/traceContext.js';
import { emitToUser } from '../realtime/emitter.js';
import type { AuthContext } from '../security/authContext.js';
import { DomainError, ForbiddenError, NotFoundError } from '../security/errors.js';
import { evaluateRbac } from '../security/rbac.js';
import { writeAuditLog, writeSecurityEvent } from './audit.service.js';
import { authorizeOperation } from './authorization.service.js';
import { lockFileForFinancialMutation } from './collection.service.js';
import { markPendingRequestsStale } from './planVersion.service.js';
import { assertFileInScope } from './scopeGuard.js';
import { toStaffNotificationDto } from './staffNotification.service.js';

// ══════════ Cancelling a file opened by mistake — §8 fileTransitions ══════════
// Only ACCOUNTING / GENERAL_MANAGER cancel files, in any status (CANCEL_FILE
// at the route, and again here so no other caller can skip it).
// DRAFT → CANCELLED: nothing is booked before activation, no grant needed.
// ACTIVE → CANCELLED: CLOSE_FILE (ACCOUNTING / GM holding FILE_CLOSE),
// and only while no live collection exists — money received is never made
// to disappear this way (a down payment counts). The file's DEBT line is
// reversed by an appended REVERSAL, never deleted (INV-4); its plan and
// installments become CANCELLED; its pending promises and open tasks, which
// would otherwise keep generating calls about a debt that no longer
// exists, are cancelled with it. One transaction, one audit row (INV-8).

export type CancelFileResult = { fileId: string; status: 'CANCELLED'; fromStatus: 'DRAFT' | 'ACTIVE'; closedAt: Date };

const canCloseActiveFile = async (auth: AuthContext, now: Date): Promise<boolean> => {
  const grant = await prisma.userPermission.findUnique({
    where: { userId_permission: { userId: auth.userId, permission: Permission.FILE_CLOSE } },
  });
  const hasPermission = grant !== null && (grant.expiresAt === null || grant.expiresAt > now);
  return evaluateRbac('CLOSE_FILE', { role: auth.role, hasPermission }).allowed;
};

export const cancelFile = async (
  auth: AuthContext,
  fileId: string,
  input: CancelFileInput,
  trace: TraceContext | undefined,
  meta: { ip: string | null; userAgent: string | null },
  now: Date,
): Promise<CancelFileResult> => {
  if (auth.role === Role.SYSTEM_ADMIN) {
    throw new ForbiddenError('SYSTEM_ADMIN has no financial/customer data access');
  }
  await authorizeOperation(auth, 'CANCEL_FILE', meta, now);
  const mayCloseActive = await canCloseActiveFile(auth, now);

  const { result, event, staleNotifications } = await prisma.$transaction(async (tx) => {
    // Same lock order as every financial mutation of this file, so a
    // collection cannot be posted between the check below and the cancel.
    await lockFileForFinancialMutation(tx, fileId);
    await assertFileInScope(tx, auth, fileId);
    const file = await tx.receivableFile.findUnique({ where: { id: fileId } });
    if (!file) {
      throw new NotFoundError('Receivable file not found');
    }
    if (file.status !== 'DRAFT' && file.status !== 'ACTIVE') {
      throw new DomainError('FILE_NOT_CANCELLABLE', `A ${file.status} file cannot be cancelled`);
    }
    const fromStatus = file.status;

    const liveCollections = await tx.collection.count({ where: { fileId, cancelledAt: null } });
    const decision = checkTransition(
      fileTransitions,
      fromStatus,
      'CANCELLED',
      { hasActivePlan: fromStatus === 'ACTIVE', balance: 0n, collectionsPostedCount: liveCollections, newDebtAdded: false },
      mayCloseActive,
    );
    if (!decision.allowed) {
      if (decision.reason === 'PERMISSION_REQUIRED') {
        await writeSecurityEvent({
          eventType: 'PERMISSION_DENIED',
          userId: auth.userId,
          entityType: 'Operation',
          entityId: 'CLOSE_FILE',
          ip: meta.ip,
          userAgent: meta.userAgent,
          note: 'ACTIVE file cancel without FILE_CLOSE',
        });
        throw new ForbiddenError('Cancelling an active file needs ACCOUNTING or GENERAL_MANAGER with the FILE_CLOSE permission', 'PERMISSION_MISSING');
      }
      if (decision.reason === 'GUARD_FAILED') {
        throw new DomainError('FILE_HAS_COLLECTIONS', 'A file with live collections cannot be cancelled; cancel the collections first');
      }
      throw new DomainError('FILE_NOT_CANCELLABLE', `A ${fromStatus} file cannot be cancelled`);
    }

    let debtReversed = 0n;
    if (fromStatus === 'ACTIVE') {
      // Reverse each DEBT line not already reversed (normally exactly one).
      const debts = await tx.ledgerEntry.findMany({ where: { fileId, entryType: 'DEBT' }, orderBy: { createdAt: 'asc' } });
      for (const debt of debts) {
        const alreadyReversed = await tx.ledgerEntry.count({ where: { reversesId: debt.id } });
        if (alreadyReversed > 0) continue;
        await tx.ledgerEntry.create({
          data: {
            customerId: debt.customerId,
            fileId,
            entryDate: now,
            entryType: 'REVERSAL',
            credit: debt.debit,
            currency: debt.currency,
            description: `Reversal of debt ${file.fileNo}: file cancelled — ${input.reason}`,
            sourceType: 'ReceivableFile',
            sourceId: fileId,
            reversesId: debt.id,
          },
        });
        debtReversed += BigInt(debt.debit.mul(100).toFixed(0));
      }
    }

    const plans = await tx.installmentPlan.updateMany({
      where: { fileId, status: { in: ['DRAFT', 'ACTIVE'] } },
      data: { status: 'CANCELLED' },
    });
    await tx.installment.updateMany({ where: { plan: { fileId, status: 'CANCELLED' } }, data: { status: 'CANCELLED' } });
    const promises = await tx.paymentPromise.updateMany({ where: { fileId, status: 'PENDING' }, data: { status: 'CANCELLED' } });
    const tasks = await tx.collectionTask.updateMany({ where: { fileId, status: { in: ['OPEN', 'IN_PROGRESS'] } }, data: { status: 'CANCELLED' } });

    // Compare-and-swap on the status read under the lock.
    const flipped = await tx.receivableFile.updateMany({ where: { id: fileId, status: fromStatus }, data: { status: 'CANCELLED', closedAt: now } });
    if (flipped.count !== 1) {
      throw new DomainError('FILE_NOT_CANCELLABLE', 'The file changed while it was being cancelled; reload and try again');
    }
    // A pending change request (vade / borç azaltma / borç silme) can no
    // longer be applied to a cancelled file: STALE, and its requester told.
    const staleNotifications = await markPendingRequestsStale(tx, {
      fileId,
      why: 'Dosya iptal edildi',
      actorUserId: auth.userId,
      trace,
      meta,
      now,
    });

    await writeAuditLog(tx, trace, {
      userId: auth.userId,
      action: 'file.cancel',
      entityType: 'ReceivableFile',
      entityId: fileId,
      oldValue: { status: fromStatus },
      newValue: {
        status: 'CANCELLED',
        debtReversed: debtReversed.toString(),
        plansCancelled: plans.count,
        promisesCancelled: promises.count,
        tasksCancelled: tasks.count,
      },
      ip: meta.ip,
      userAgent: meta.userAgent,
      note: input.reason,
    });

    const domainEvent: DomainEvent = {
      type: 'FileCancelled',
      payload: { fileId, customerId: file.customerId, branchId: file.branchId, assignedUserId: file.assignedUserId, fromStatus },
    };
    return {
      result: { fileId, status: 'CANCELLED' as const, fromStatus, closedAt: now },
      event: domainEvent,
      staleNotifications,
    };
  });

  await prisma.domainEventLog.create({
    data: {
      eventType: event.type,
      aggregateId: fileId,
      payload: event.payload as Prisma.InputJsonValue,
      ...(trace?.requestId !== undefined ? { requestId: trace.requestId } : {}),
    },
  });
  events.emit(event);
  for (const n of staleNotifications) emitToUser(n.userId, 'notification:new', toStaffNotificationDto(n));
  return result;
};
