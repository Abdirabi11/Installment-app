import type { PostCollectionInput, RemainderDispositionInput, SearchCollectionInput } from '@alacak-takip/shared';
import {
  allocate,
  carryForward,
  checkCollectionControls,
  checkTransition,
  deriveInstallmentStatus,
  fileTransitions,
  linesTotal,
  reinstateLines,
  type AllocationMode,
  type InstallmentSnapshot,
  type LocalDate,
} from '@alacak-takip/domain';
import { Role, type Prisma } from '@prisma/client';

import { env } from '../config/env.js';
import { prisma } from '../db.js';
import { events, type DomainEvent } from '../events/events.js';
import type { TraceContext } from '../middlewares/traceContext.js';
import type { AuthContext } from '../security/authContext.js';
import { DomainError, ForbiddenError, NotFoundError } from '../security/errors.js';
import { writeAuditLog } from './audit.service.js';
import { authorizeOperation } from './authorization.service.js';
import { fileScopeFilter } from './file.service.js';
import { calendarDayRange, istanbulDate, localDateToJsDate, toLocalDate } from './localDate.util.js';
import { decimalToMinorUnits, minorUnitsToDecimal } from './money.util.js';
import { lineDtos, markPendingRequestsStale, openLinesOfPlan, readActivePlan, supersedeWithVersion } from './planVersion.service.js';
import { assertFileInScope } from './scopeGuard.js';
import { generateReceiptNo } from './sequence.util.js';

const assertCollectionAccess = (auth: AuthContext): void => {
  if (auth.role === Role.SYSTEM_ADMIN) {
    throw new ForbiddenError('SYSTEM_ADMIN has no financial/customer data access');
  }
};

// ══════════ Domain events — collected inside the tx, emitted after commit ══════════
// §11.1: "Events are emitted after commit, never inside the transaction. An
// event for a rolled-back transaction is a lie." Persisted to
// DomainEventLog before dispatch (the debugging trail when a notification
// goes missing), then handed to the real in-process emitter — whose
// registered fan-out handlers (events/fanout.ts) turn it into BullMQ jobs.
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

// ══════════ Remainder disposition — §9, INV-7 ══════════
// ADVANCE and OFFSET are fully implemented (self-contained ledger/advance
// writes). REFUND is audit-flagged only — issuing an actual Refund row is
// the separately authorised issueRefund() (REFUND_ISSUE), Step 2.
// Both ADVANCE and REFUND dispositions record the exact same thing — a
// claimable CustomerAdvance balance. The schema has no "earmarked for
// refund" concept distinct from a generic advance; amount/usedAmount is the
// only trackable balance it supports. Recording REFUND this way is what
// lets issueRefund() (Step 2) later validate "does the customer actually
// have this much available" against real data, rather than trusting an
// untracked flag — without it, INV-7's "overpayment is never discarded"
// would hold only narratively (via the audit log), not actionably.
const createAdvanceFromRemainder = async (
  tx: Prisma.TransactionClient,
  params: { customerId: string; fileId: string; currency: string; amount: bigint; collectionId: string; now: Date },
  description: string,
): Promise<string> => {
  const advance = await tx.customerAdvance.create({
    data: {
      customerId: params.customerId,
      amount: minorUnitsToDecimal(params.amount),
      currency: params.currency,
      sourceCollectionId: params.collectionId,
    },
  });
  // Customer-level: this credit is the customer's banked money, not a
  // reduction of this file's debt (the file's share was booked as the
  // COLLECTION credit). fileId records where it came from.
  await tx.ledgerEntry.create({
    data: {
      customerId: params.customerId,
      fileId: params.fileId,
      entryDate: params.now,
      entryType: 'ADVANCE_IN',
      credit: minorUnitsToDecimal(params.amount),
      currency: params.currency,
      description,
      sourceType: 'Collection',
      sourceId: params.collectionId,
    },
  });
  return advance.id;
};

const applyRemainderDisposition = async (
  tx: Prisma.TransactionClient,
  params: {
    auth: AuthContext;
    customerId: string;
    fileId: string;
    currency: string;
    amount: bigint;
    collectionId: string;
    disposition: RemainderDispositionInput;
    now: Date;
    trace: TraceContext | undefined;
    meta: { ip: string | null; userAgent: string | null };
  },
): Promise<void> => {
  switch (params.disposition.kind) {
    case 'ADVANCE': {
      await createAdvanceFromRemainder(tx, params, 'Overpayment applied as customer advance');
      return;
    }
    case 'REFUND': {
      await createAdvanceFromRemainder(tx, params, 'Overpayment flagged for refund — pending REFUND_ISSUE');
      return;
    }
    case 'OFFSET': {
      const targetFile = await tx.receivableFile.findUnique({ where: { id: params.disposition.targetFileId } });
      if (!targetFile || targetFile.customerId !== params.customerId || targetFile.status !== 'ACTIVE') {
        throw new DomainError(
          'OFFSET_TARGET_INVALID',
          'targetFileId must be an ACTIVE file belonging to the same customer',
        );
      }
      // The target is a second file this posting writes to (its ledger), so
      // it must be in the caller's scope too — same customer is not enough:
      // that customer's other files may sit in another branch or be assigned
      // to another agent.
      await assertFileInScope(tx, params.auth, params.disposition.targetFileId);
      // §9 OFFSET = bank the remainder as an advance, then apply that advance
      // to the target file — the same bookkeeping as POST /advances/apply
      // (allocations on the target's installments, a balanced ADVANCE_APPLIED
      // pair), inside this transaction. Both files were locked up front, in
      // id order (postCollectionCore), so the target lock taken below is a
      // no-op. If the target owes less than the remainder, what is left
      // simply stays in the advance.
      const advanceId = await createAdvanceFromRemainder(tx, params, `Overpayment offset to file ${params.disposition.targetFileId}`);
      await applyAdvanceToFile(tx, {
        auth: params.auth,
        advanceId,
        fileId: params.disposition.targetFileId,
        amount: params.amount,
        now: params.now,
        trace: params.trace,
        meta: params.meta,
      });
      return;
    }
  }
};

// Posting-control limits (env.ts), in minor units for the domain check.
const COLLECTION_LIMITS = {
  backdateWindowDays: env.BACKDATE_WINDOW_DAYS,
  maxCollectionAmount: BigInt(env.COLLECTION_MAX_TRY) * 100n,
  staffOverpaymentLimit: BigInt(env.STAFF_OVERPAYMENT_LIMIT_TRY) * 100n,
};
// Who may backdate past the window and handle large or refundable
// overpayments: everyone above a collection agent.
const SUPERVISOR_ROLES: ReadonlySet<Role> = new Set([Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER]);

// ══════════ Lock hierarchy for financial mutations on a file — §9.1 ══════════
// Every transaction that changes a file's installments or status (posting,
// cancellation, correction, advance application) takes its locks in ONE
// order: ReceivableFile → ACTIVE InstallmentPlan → (Collection, for cancel).
// Posting once locked only the plan and wrote ReceivableFile later (the
// COMPLETED flip in recomputeInstallmentsAndFile) while cancellation locked
// the file first — racing a payoff against a cancel deadlocked (40P01).
// Taking the file lock up front, everywhere, removes that cycle.
//
// FOR NO KEY UPDATE rather than FOR UPDATE on the file: it still serialises
// every mutation of this file against each other (and against plan
// activation's FOR UPDATE), but does not block the FOR KEY SHARE lock that
// foreign-key checks take. An OFFSET disposition inserts a LedgerEntry
// against a *different* file; under FOR UPDATE, two files offsetting into
// each other concurrently would deadlock on those FK checks instead. It is
// the same lock Postgres takes for the plain UPDATE this row later gets.
// Explicit ::uuid casts: Prisma binds interpolated params as `text`, and
// Postgres has no implicit uuid = text operator.
export const lockFileForFinancialMutation = async (tx: Prisma.TransactionClient, fileId: string): Promise<void> => {
  await tx.$queryRaw`SELECT id FROM "ReceivableFile" WHERE id = ${fileId}::uuid FOR NO KEY UPDATE`;
  await tx.$queryRaw`
    SELECT id FROM "InstallmentPlan"
    WHERE "fileId" = ${fileId}::uuid AND status = 'ACTIVE'
    FOR UPDATE`;
};

// ══════════ Applying a customer advance to a file — §9 ══════════
// Shared by POST /advances/apply and the OFFSET disposition. The caller must
// already hold lockFileForFinancialMutation(fileId) and a row lock on the
// advance (or have created the advance in this same transaction).
//
// Ledger (§5 conventions): moving money from a customer's advance to a file
// adds no cash, so it is a balanced pair —
//   ADVANCE_APPLIED debit  — the advance account (fileId = the file the
//                            advance was banked from, or null)
//   ADVANCE_APPLIED credit — the target file, reducing its debt
// and nets to zero at customer level. The funding collection is marked
// fundedByAdvanceId so it can never be "cancelled" like new cash.
export type AdvanceApplication = {
  collectionId: string;
  appliedAmount: bigint;
  unappliedRemainder: bigint;
  allocations: ReadonlyArray<{ installmentId: string; amount: bigint }>;
};

export const applyAdvanceToFile = async (
  tx: Prisma.TransactionClient,
  params: {
    auth: AuthContext;
    advanceId: string;
    fileId: string;
    amount: bigint;
    now: Date;
    trace: TraceContext | undefined;
    meta: { ip: string | null; userAgent: string | null };
  },
): Promise<AdvanceApplication> => {
  const { auth, advanceId, fileId, amount, now } = params;

  const advance = await tx.customerAdvance.findUnique({ where: { id: advanceId } });
  if (!advance) {
    throw new NotFoundError('Customer advance not found');
  }
  if (advance.voidedAt) {
    throw new DomainError('ADVANCE_VOIDED', 'This advance was voided when its source collection was cancelled');
  }
  const available = decimalToMinorUnits(advance.amount) - decimalToMinorUnits(advance.usedAmount);
  if (amount > available) {
    throw new DomainError('INSUFFICIENT_ADVANCE_BALANCE', `Requested application of ${amount} exceeds available balance of ${available}`);
  }

  const file = await tx.receivableFile.findUnique({ where: { id: fileId } });
  if (!file) {
    throw new NotFoundError('Receivable file not found');
  }
  if (file.customerId !== advance.customerId) {
    throw new DomainError('ADVANCE_CUSTOMER_MISMATCH', "The advance does not belong to this file's customer");
  }
  if (file.status !== 'ACTIVE') {
    throw new DomainError('FILE_NOT_ACTIVE', 'An advance can only be applied to an ACTIVE file');
  }
  if (file.currency !== advance.currency) {
    throw new DomainError('CURRENCY_MISMATCH', 'The advance and the file are in different currencies');
  }

  const plan = await tx.installmentPlan.findFirst({
    where: { fileId, status: 'ACTIVE' },
    include: { installments: { orderBy: { seq: 'asc' } } },
  });
  if (!plan) {
    throw new DomainError('NO_ACTIVE_PLAN', 'File has no ACTIVE installment plan');
  }

  const today = istanbulDate(now);
  const snapshot: InstallmentSnapshot[] = plan.installments.map((i) => ({
    id: i.id,
    seq: i.seq,
    dueDate: toLocalDate(i.dueDate),
    amount: decimalToMinorUnits(i.amount),
    paidAmount: decimalToMinorUnits(i.paidAmount),
  }));
  const result = allocate(amount, snapshot, { kind: 'AUTO' }, today);
  if (!result.ok) {
    throw new DomainError(result.error.code, result.error.message);
  }
  const { allocations, remainder } = result.value;
  // Only what the file can take is drawn; any excess stays in the advance.
  const appliedAmount = amount - remainder;
  if (appliedAmount === 0n) {
    throw new DomainError('NOTHING_TO_APPLY', 'The file has no open balance to apply the advance to');
  }

  const receiptNo = await generateReceiptNo(tx, now);
  const collection = await tx.collection.create({
    data: {
      receiptNo,
      fileId,
      customerId: file.customerId,
      amount: minorUnitsToDecimal(appliedAmount),
      currency: advance.currency,
      paidAt: localDateToJsDate(today),
      method: 'OTHER',
      isDownPayment: false,
      description: `Applied from customer advance ${advanceId}`,
      createdById: auth.userId,
      fundedByAdvanceId: advanceId,
    },
  });
  await tx.collectionAllocation.createMany({
    data: allocations.map((a) => ({ collectionId: collection.id, installmentId: a.installmentId, amount: minorUnitsToDecimal(a.amount) })),
  });
  await tx.customerAdvance.update({
    where: { id: advanceId },
    data: { usedAmount: minorUnitsToDecimal(decimalToMinorUnits(advance.usedAmount) + appliedAmount) },
  });

  const origin = advance.sourceCollectionId
    ? await tx.collection.findUnique({ where: { id: advance.sourceCollectionId }, select: { fileId: true } })
    : null;
  await tx.ledgerEntry.create({
    data: {
      customerId: file.customerId,
      fileId: origin?.fileId ?? null,
      entryDate: now,
      entryType: 'ADVANCE_APPLIED',
      debit: minorUnitsToDecimal(appliedAmount),
      currency: advance.currency,
      description: `Advance ${advanceId} drawn for file ${fileId}`,
      sourceType: 'CustomerAdvance',
      sourceId: advanceId,
    },
  });
  await tx.ledgerEntry.create({
    data: {
      customerId: file.customerId,
      fileId,
      entryDate: now,
      entryType: 'ADVANCE_APPLIED',
      credit: minorUnitsToDecimal(appliedAmount),
      currency: advance.currency,
      description: `Advance ${advanceId} applied to file`,
      sourceType: 'Collection',
      sourceId: collection.id,
    },
  });

  await recomputeInstallmentsAndFile(tx, {
    fileId,
    planId: plan.id,
    deltas: allocations.map((a) => ({ installmentId: a.installmentId, delta: a.amount })),
    effectiveDate: now,
    today,
    allowFileReopen: false,
  });

  await writeAuditLog(tx, params.trace, {
    userId: auth.userId,
    action: 'advance.apply',
    entityType: 'CustomerAdvance',
    entityId: advanceId,
    newValue: {
      fileId,
      collectionId: collection.id,
      appliedAmount: appliedAmount.toString(),
      allocations: allocations.map((a) => ({ installmentId: a.installmentId, amount: a.amount.toString() })),
    },
    ip: params.meta.ip,
    userAgent: params.meta.userAgent,
  });

  return { collectionId: collection.id, appliedAmount, unappliedRemainder: remainder, allocations };
};

// ══════════ Installment / file cache recompute — shared by posting AND
// cancellation, since a reversal is just a negative delta — §9.1, §8 ══════════
export const recomputeInstallmentsAndFile = async (
  tx: Prisma.TransactionClient,
  params: {
    fileId: string;
    planId: string;
    deltas: readonly { installmentId: string; delta: bigint }[]; // + payment, - reversal
    effectiveDate: Date;
    today: LocalDate;
    allowFileReopen: boolean; // true for cancellation
  },
): Promise<void> => {
  if (params.deltas.length === 0) {
    return;
  }

  const affectedIds = params.deltas.map((d) => d.installmentId);
  // The whole plan, not just the installments paid: a payment on one
  // installment can move where another's carried remainder lands (§8.1).
  // The plan row is locked by the caller, so this read is stable.
  const installments = await tx.installment.findMany({ where: { planId: params.planId } });

  // Only allocations belonging to still-valid (non-cancelled), non-reversal
  // rows count toward "first allocation" — a cancelled collection's own
  // allocation row is never deleted (INV-4), so it must be excluded here or
  // a reversed installment would wrongly keep looking "paid early" forever.
  const priorAllocations = await tx.collectionAllocation.findMany({
    where: { installmentId: { in: affectedIds }, isReversal: false, collection: { cancelledAt: null } },
    include: { collection: { select: { paidAt: true } } },
  });
  const firstAllocationDateByInstallment = new Map<string, Date>();
  for (const a of priorAllocations) {
    const existing = firstAllocationDateByInstallment.get(a.installmentId);
    if (!existing || a.collection.paidAt < existing) {
      firstAllocationDateByInstallment.set(a.installmentId, a.collection.paidAt);
    }
  }

  const deltaById = new Map<string, bigint>();
  for (const d of params.deltas) {
    deltaById.set(d.installmentId, (deltaById.get(d.installmentId) ?? 0n) + d.delta);
  }

  const live = installments
    .filter((i) => i.status !== 'CANCELLED')
    .map((i) => ({ row: i, paid: decimalToMinorUnits(i.paidAmount) + (deltaById.get(i.id) ?? 0n) }));
  const carry = carryForward(
    live.map(({ row, paid }) => ({
      id: row.id,
      seq: row.seq,
      dueDate: toLocalDate(row.dueDate),
      amount: decimalToMinorUnits(row.amount),
      paidAmount: paid,
      cancelled: false,
    })),
  );

  for (const { row, paid } of live) {
    const entry = carry.get(row.id);
    const carriedDueDate = entry?.carriedToId ? localDateToJsDate(entry.effectiveDueDate) : null;
    const paidChanged = deltaById.has(row.id);
    const carryChanged = (row.carriedDueDate?.getTime() ?? null) !== (carriedDueDate?.getTime() ?? null);
    if (!paidChanged && !carryChanged) continue;

    // firstAllocationDate only matters once fully paid (PAID vs PAID_EARLY);
    // an installment reached here only through a carry change is partly
    // paid, so it never reads it.
    const firstAllocDate = firstAllocationDateByInstallment.get(row.id) ?? params.effectiveDate;
    const status = deriveInstallmentStatus({
      amount: decimalToMinorUnits(row.amount),
      paidAmount: paid,
      // §8.1: overdue from the date the remainder is owed on.
      dueDate: entry?.effectiveDueDate ?? toLocalDate(row.dueDate),
      firstAllocationDate: toLocalDate(firstAllocDate),
      today: params.today,
      cancelled: false,
    });

    await tx.installment.update({
      where: { id: row.id },
      data: { paidAmount: minorUnitsToDecimal(paid), status, carriedDueDate },
    });
  }

  const balanceAgg = await tx.installment.aggregate({
    where: { planId: params.planId },
    _sum: { amount: true, paidAmount: true },
  });
  const totalAmount = decimalToMinorUnits(balanceAgg._sum.amount ?? minorUnitsToDecimal(0n));
  const totalPaid = decimalToMinorUnits(balanceAgg._sum.paidAmount ?? minorUnitsToDecimal(0n));
  const balance = totalAmount - totalPaid;

  const file = await tx.receivableFile.findUniqueOrThrow({ where: { id: params.fileId } });

  if (balance === 0n && file.status === 'ACTIVE') {
    await tx.receivableFile.update({
      where: { id: params.fileId },
      data: { status: 'COMPLETED', closedAt: new Date() },
    });
    // The file left ACTIVE: a pending change request can no longer be
    // applied (client, 2026-11-01). The requester sees it on the bell.
    await markPendingRequestsStale(tx, {
      fileId: params.fileId,
      why: 'Dosya tamamlandı (borç ödendi)',
      actorUserId: null,
      trace: undefined,
      meta: { ip: null, userAgent: null },
      now: params.effectiveDate,
    });
    return;
  }

  if (balance > 0n && file.status === 'COMPLETED' && params.allowFileReopen) {
    // A cancellation reduced total paid below the file total, reopening it.
    // Treated as satisfying newDebtAdded's intent — §8's COMPLETED ->
    // ACTIVE transition exists so a file isn't permanently stuck once its
    // balance is no longer zero, whether from new debt or a reversed
    // payment.
    const decision = checkTransition(
      fileTransitions,
      'COMPLETED',
      'ACTIVE',
      { hasActivePlan: true, balance, collectionsPostedCount: 1, newDebtAdded: true },
      true,
    );
    if (decision.allowed) {
      await tx.receivableFile.update({ where: { id: params.fileId }, data: { status: 'ACTIVE', closedAt: null } });
    }
  }
};

export type CollectionDto = {
  id: string;
  receiptNo: string;
  fileId: string;
  customerId: string;
  amount: string;
  currency: string;
  paidAt: Date;
  method: string;
  isDownPayment: boolean;
  cancelledAt: Date | null;
  replacesId: string | null;
  allocations: Array<{ installmentId: string; amount: string }>;
  remainder: string;
  warnings: Array<{ code: string; message: string }>;
};

// A leaner shape for listing many rows — remainder/warnings (on
// CollectionDto above) are transient results of the allocation computed at
// post time, never stored columns, so they don't mean anything to
// reconstruct for an already-posted row read back later. Their lasting
// effect already lives in the ledger/advance rows postCollectionCore wrote.
export type CollectionListItem = {
  id: string;
  receiptNo: string;
  fileId: string;
  fileNo: string;
  customerId: string;
  customerName: string; // Hasta Adı — via the collection's file
  amount: string;
  currency: string;
  paidAt: Date;
  method: string;
  isDownPayment: boolean;
  description: string | null;
  cancelledAt: Date | null;
  replacesId: string | null;
};

export type CollectionSearchResult = { items: CollectionListItem[]; total: number; page: number; pageSize: number };

// Viewing tier — same as View file/statement (§13.2). Scoped through the
// `file` relation (Collection has one, unlike CollectionTask) exactly like
// searchPromises scopes through `customer`.
export const searchCollections = async (auth: AuthContext, query: SearchCollectionInput): Promise<CollectionSearchResult> => {
  assertCollectionAccess(auth);

  const paid = calendarDayRange(query);
  const where: Prisma.CollectionWhereInput = {
    // The branch filter narrows inside the caller's file scope (§13.1).
    // Alacak Türü (dashboard drill-down, §4) narrows the same way.
    file: {
      AND: [fileScopeFilter(auth), ...(query.branchId ? [{ branchId: query.branchId }] : []), ...(query.type ? [{ type: query.type }] : [])],
    },
    ...(paid ? { paidAt: paid } : {}),
    ...(query.staffId ? { createdById: query.staffId } : {}),
    ...(query.fileId ? { fileId: query.fileId } : {}),
    ...(query.customerId ? { customerId: query.customerId } : {}),
    ...(query.cancelled === true ? { cancelledAt: { not: null } } : {}),
    ...(query.cancelled === false ? { cancelledAt: null } : {}),
  };

  const [rows, total] = await prisma.$transaction([
    prisma.collection.findMany({
      where,
      orderBy: { paidAt: 'desc' },
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
      include: { file: { select: { fileNo: true, customer: { select: { fullName: true } } } } },
    }),
    prisma.collection.count({ where }),
  ]);

  return {
    items: rows.map((c) => ({
      id: c.id,
      receiptNo: c.receiptNo,
      fileId: c.fileId,
      fileNo: c.file.fileNo,
      customerId: c.customerId,
      customerName: c.file.customer.fullName,
      amount: decimalToMinorUnits(c.amount).toString(),
      currency: c.currency,
      paidAt: c.paidAt,
      method: c.method,
      isDownPayment: c.isDownPayment,
      description: c.description,
      cancelledAt: c.cancelledAt,
      replacesId: c.replacesId,
    })),
    total,
    page: query.page,
    pageSize: query.pageSize,
  };
};

// ══════════ Posting core — §9.1. Highest-risk code in the system; do not
// compress. Assumes it owns the transaction's locking; safe to call more
// than once in the same tx (Postgres row locks are idempotent per tx). ══════════
const postCollectionCore = async (
  tx: Prisma.TransactionClient,
  params: {
    auth: AuthContext;
    fileId: string;
    input: PostCollectionInput;
    idempotencyKey: string;
    now: Date;
    trace: TraceContext | undefined;
    meta: { ip: string | null; userAgent: string | null };
    replacesId?: string;
    // A correction's own stated reason also covers its backdating.
    correctionReason?: string;
  },
): Promise<{ dto: CollectionDto; pendingEvent: PendingEvent }> => {
  const { auth, fileId, input, idempotencyKey, now } = params;

  // 1. Serialise all posting on this file — see lockFileForFinancialMutation.
  // An OFFSET also writes to a second file: lock both, lower id first, so
  // two opposite offsets (A→B and B→A) can never hold one lock each.
  const offsetTarget = input.remainderDisposition?.kind === 'OFFSET' ? input.remainderDisposition.targetFileId : undefined;
  if (offsetTarget === fileId) {
    throw new DomainError('OFFSET_TARGET_INVALID', 'An overpayment cannot be offset to the file it was paid on');
  }
  // OFFSET applies the overpayment to another file as an advance — the same
  // bookkeeping as POST /advances/apply, so the same rule: APPLY_ADVANCE
  // (ACCOUNTING / GENERAL_MANAGER). ADVANCE and REFUND only bank it.
  if (offsetTarget !== undefined) {
    await authorizeOperation(auth, 'APPLY_ADVANCE', params.meta, now);
  }
  for (const id of [fileId, ...(offsetTarget ? [offsetTarget] : [])].sort()) {
    await lockFileForFinancialMutation(tx, id);
  }
  // §13.1 — checked after the lock, so a concurrent reassignment of the file
  // can't slip between this check and the writes below.
  await assertFileInScope(tx, auth, fileId);

  const file = await tx.receivableFile.findUnique({ where: { id: fileId } });
  if (!file) {
    throw new NotFoundError('Receivable file not found');
  }
  // INV-12: a file in legal follow-up (legalStatus) still accepts
  // collections — legalStatus is orthogonal to status and is not checked.
  if (file.status !== 'ACTIVE') {
    throw new DomainError('FILE_NOT_ACTIVE', 'Collections can only be posted against an ACTIVE file');
  }

  const plan = await tx.installmentPlan.findFirst({
    where: { fileId, status: 'ACTIVE' },
    include: { installments: { orderBy: { seq: 'asc' } } },
  });
  if (!plan) {
    throw new DomainError('NO_ACTIVE_PLAN', 'File has no ACTIVE installment plan');
  }

  // 2. Re-read installments with current paidAmount (post-lock).
  const snapshot: InstallmentSnapshot[] = plan.installments.map((i) => ({
    id: i.id,
    seq: i.seq,
    dueDate: toLocalDate(i.dueDate),
    amount: decimalToMinorUnits(i.amount),
    paidAmount: decimalToMinorUnits(i.paidAmount),
  }));
  const today = istanbulDate(now);

  // 3. Pure domain call.
  const mode: AllocationMode = input.mode;
  const allocationResult = allocate(input.amount, snapshot, mode, today);
  if (!allocationResult.ok) {
    throw new DomainError(allocationResult.error.code, allocationResult.error.message);
  }
  const { allocations, remainder, warnings } = allocationResult.value;

  const olderOverdueWarning = warnings.find((w) => w.code === 'WARN_OLDER_OVERDUE_EXISTS');
  if (olderOverdueWarning && !input.targetedAcknowledged) {
    throw new DomainError(
      'OLDER_OVERDUE_REQUIRES_ACKNOWLEDGEMENT',
      'An older overdue installment exists; resubmit with targetedAcknowledged: true to proceed',
    );
  }

  // Posting controls: no future or pre-file dates, supervisor + reason for
  // backdating past the window, a ceiling per collection, and no staff-made
  // refundable overpayment (domain collection/controls.ts). "Today" is the
  // İstanbul date — the day the staff member is actually living in.
  // "Before the file existed" means before its FIRST plan was activated: a
  // due-date change or debt reduction activates a new version today, and a
  // payment received last week is still not from before the file.
  const firstActivation = await tx.installmentPlan.aggregate({ where: { fileId, activatedAt: { not: null } }, _min: { activatedAt: true } });
  const controls = checkCollectionControls({
    amount: input.amount,
    remainder,
    disposition: input.remainderDisposition?.kind ?? null,
    paidAt: input.paidAt,
    today: istanbulDate(now),
    fileOpenedOn: istanbulDate(firstActivation._min.activatedAt ?? plan.activatedAt ?? file.openedAt),
    authority: SUPERVISOR_ROLES.has(auth.role) ? 'SUPERVISOR' : 'STAFF',
    backdateReason: input.backdateReason ?? params.correctionReason ?? null,
    limits: COLLECTION_LIMITS,
  });
  if (!controls.ok) {
    throw new DomainError(controls.error.code, controls.error.message);
  }
  const backdated = controls.value.backdatedDays > env.BACKDATE_WINDOW_DAYS;

  // INV-7
  if (remainder > 0n && !input.remainderDisposition) {
    throw new DomainError(
      'REMAINDER_DISPOSITION_REQUIRED',
      `Remainder of ${remainder} requires a disposition (ADVANCE, REFUND, or OFFSET)`,
    );
  }

  // 4. Writes.
  const receiptNo = await generateReceiptNo(tx, now);

  const collection = await tx.collection.create({
    data: {
      receiptNo,
      fileId,
      customerId: file.customerId,
      amount: minorUnitsToDecimal(input.amount),
      currency: file.currency,
      paidAt: localDateToJsDate(input.paidAt),
      method: input.method,
      isDownPayment: false,
      createdById: auth.userId,
      idempotencyKey,
      ...(input.accountId !== undefined ? { accountId: input.accountId } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(params.replacesId !== undefined ? { replacesId: params.replacesId } : {}),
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

  // §5 — cash is booked once. COLLECTION carries what settled this file
  // (the allocated amount); any remainder is booked by its disposition below
  // (ADVANCE_IN), never on top of the full amount.
  const allocated = input.amount - remainder;
  await tx.ledgerEntry.create({
    data: {
      customerId: file.customerId,
      fileId,
      entryDate: localDateToJsDate(input.paidAt),
      entryType: 'COLLECTION',
      credit: minorUnitsToDecimal(allocated),
      currency: file.currency,
      description: input.description ?? 'Collection',
      sourceType: 'Collection',
      sourceId: collection.id,
    },
  });

  if (remainder > 0n && input.remainderDisposition) {
    await applyRemainderDisposition(tx, {
      auth,
      customerId: file.customerId,
      fileId,
      currency: file.currency,
      amount: remainder,
      collectionId: collection.id,
      disposition: input.remainderDisposition,
      now,
      trace: params.trace,
      meta: params.meta,
    });
  }

  await recomputeInstallmentsAndFile(tx, {
    fileId,
    planId: plan.id,
    deltas: allocations.map((a) => ({ installmentId: a.installmentId, delta: a.amount })),
    effectiveDate: localDateToJsDate(input.paidAt),
    today,
    allowFileReopen: false,
  });

  // 5. Audit — INV-8, same transaction as the mutation.
  await writeAuditLog(tx, params.trace, {
    userId: auth.userId,
    action: 'collection.post',
    entityType: 'Collection',
    entityId: collection.id,
    newValue: {
      fileId,
      amount: input.amount.toString(),
      mode: input.mode.kind,
      allocations: allocations.map((a) => ({ installmentId: a.installmentId, amount: a.amount.toString() })),
      remainder: remainder.toString(),
      remainderDisposition: input.remainderDisposition?.kind ?? null,
      targetedAcknowledged: input.targetedAcknowledged ?? false,
      paidAt: localDateToJsDate(input.paidAt).toISOString().slice(0, 10),
      ...(backdated
        ? { backdatedDays: controls.value.backdatedDays, backdateReason: input.backdateReason ?? params.correctionReason ?? null }
        : {}),
      ...(params.replacesId !== undefined ? { replacesId: params.replacesId } : {}),
    },
    ip: params.meta.ip,
    userAgent: params.meta.userAgent,
  });

  const pendingEvent: PendingEvent = {
    domainEvent: {
      type: 'CollectionPosted',
      payload: {
        collectionId: collection.id,
        fileId,
        customerId: file.customerId,
        amount: input.amount.toString(),
        currency: file.currency,
        branchId: file.branchId,
        assignedUserId: file.assignedUserId,
      },
    },
    aggregateId: collection.id,
    requestId: params.trace?.requestId,
  };

  const dto: CollectionDto = {
    id: collection.id,
    receiptNo: collection.receiptNo,
    fileId,
    customerId: file.customerId,
    amount: input.amount.toString(),
    currency: file.currency,
    paidAt: collection.paidAt,
    method: collection.method,
    isDownPayment: false,
    cancelledAt: null,
    replacesId: collection.replacesId,
    allocations: allocations.map((a) => ({ installmentId: a.installmentId, amount: a.amount.toString() })),
    remainder: remainder.toString(),
    warnings: warnings.map((w) => ({ code: w.code, message: w.message })),
  };

  return { dto, pendingEvent };
};

export const postCollection = async (
  auth: AuthContext,
  fileId: string,
  input: PostCollectionInput,
  idempotencyKey: string,
  trace: TraceContext | undefined,
  meta: { ip: string | null; userAgent: string | null },
  now: Date,
): Promise<CollectionDto> => {
  assertCollectionAccess(auth);
  // Defence in depth: the same §13.2 check as the route, so a caller that
  // skips the route (a script, a job) cannot skip the rule.
  await authorizeOperation(auth, 'POST_COLLECTION', meta, now);

  const result = await prisma.$transaction(
    async (tx) => postCollectionCore(tx, { auth, fileId, input, idempotencyKey, now, trace, meta }),
    { isolationLevel: 'ReadCommitted', timeout: 10_000 },
  );

  await persistAndEmitEvent(result.pendingEvent);
  return result.dto;
};

// ══════════ Collection reversal after a plan change (COLLECTION_REVERSAL) ══════════
// The cancelled collection's allocations on SUPERSEDED versions: their
// installments' paid cache drops by the reversed amount (the reversal
// allocation rows are already written — check 1 compares the cache with
// them), then the amounts are added back as open on a new version of the
// plan in force (domain reinstateLines), the file reopens if it had been
// completed, and a pending change request built on the replaced version
// becomes STALE. Audited as plan.collection_reversal with old and new lines.
const reinstateOnNewVersion = async (
  tx: Prisma.TransactionClient,
  params: {
    auth: AuthContext;
    fileId: string;
    receiptNo: string;
    reason: string;
    allocations: ReadonlyArray<{ installmentId: string; amount: Prisma.Decimal; installment: { seq: number; dueDate: Date } }>;
    now: Date;
    trace: TraceContext | undefined;
    meta: { ip: string | null; userAgent: string | null };
  },
): Promise<{ planId: string; amount: bigint }> => {
  const today = istanbulDate(params.now);
  const byInstallment = new Map<string, { amount: bigint; seq: number; dueDate: Date }>();
  for (const a of params.allocations) {
    const prev = byInstallment.get(a.installmentId);
    byInstallment.set(a.installmentId, { amount: (prev?.amount ?? 0n) + decimalToMinorUnits(a.amount), seq: a.installment.seq, dueDate: a.installment.dueDate });
  }
  for (const [installmentId, r] of byInstallment) {
    const row = await tx.installment.findUniqueOrThrow({ where: { id: installmentId } });
    const paid = decimalToMinorUnits(row.paidAmount) - r.amount;
    await tx.installment.update({
      where: { id: installmentId },
      data: {
        paidAmount: minorUnitsToDecimal(paid),
        status: deriveInstallmentStatus({
          amount: decimalToMinorUnits(row.amount),
          paidAmount: paid,
          dueDate: toLocalDate(row.dueDate),
          firstAllocationDate: null,
          today,
          cancelled: row.status === 'CANCELLED',
        }),
      },
    });
  }

  const current = await readActivePlan(tx, params.fileId);
  if (!current) throw new DomainError('NO_ACTIVE_PLAN', 'File has no ACTIVE installment plan');
  const before = openLinesOfPlan(current);
  const reinstated = [...byInstallment].map(([sourceInstallmentId, r]) => ({ sourceInstallmentId, seq: r.seq, originalDueDate: toLocalDate(r.dueDate), amount: r.amount }));
  const after = reinstateLines(before, reinstated, today);
  const amount = reinstated.reduce((sum, r) => sum + r.amount, 0n);
  const next = await supersedeWithVersion(
    tx,
    current,
    after,
    { changeKind: 'COLLECTION_REVERSAL', reason: `Tahsilat iptali ${params.receiptNo}: ${params.reason}`, changedById: params.auth.userId, changeRequestId: null },
    params.now,
  );

  // Owed again: a file completed by this payment (or by a reduction to
  // zero) is ACTIVE again — §8 COMPLETED → ACTIVE, as in
  // recomputeInstallmentsAndFile.
  const file = await tx.receivableFile.findUniqueOrThrow({ where: { id: params.fileId } });
  if (file.status === 'COMPLETED') {
    const decision = checkTransition(fileTransitions, 'COMPLETED', 'ACTIVE', { hasActivePlan: true, balance: amount, collectionsPostedCount: 1, newDebtAdded: true }, true);
    if (decision.allowed) await tx.receivableFile.update({ where: { id: params.fileId }, data: { status: 'ACTIVE', closedAt: null } });
  }
  await markPendingRequestsStale(tx, {
    fileId: params.fileId,
    why: `Tahsilat iptali ${params.receiptNo} planı değiştirdi`,
    actorUserId: params.auth.userId,
    trace: params.trace,
    meta: params.meta,
    now: params.now,
  });

  await writeAuditLog(tx, params.trace, {
    userId: params.auth.userId,
    action: 'plan.collection_reversal',
    entityType: 'ReceivableFile',
    entityId: params.fileId,
    oldValue: { planId: current.id, version: current.version, openBalance: linesTotal(before).toString(), lines: lineDtos(before) },
    newValue: {
      planId: next.id,
      version: next.version,
      changeKind: 'COLLECTION_REVERSAL',
      receiptNo: params.receiptNo,
      reinstatedAmount: amount.toString(),
      openBalance: linesTotal(after).toString(),
      lines: lineDtos(after),
    },
    ip: params.meta.ip,
    userAgent: params.meta.userAgent,
    note: params.reason,
  });
  return { planId: next.id, amount };
};

// ══════════ Cancellation core — INV-4, §9.1's cancellation note. Never
// deletes: sets the three post-posting fields, inserts negated mirror
// allocations, inserts a REVERSAL ledger entry, recomputes statuses. ══════════
const cancelCollectionCore = async (
  tx: Prisma.TransactionClient,
  params: {
    auth: AuthContext;
    collectionId: string;
    reason: string;
    now: Date;
    trace: TraceContext | undefined;
    meta: { ip: string | null; userAgent: string | null };
  },
): Promise<{ collection: { id: string; fileId: string; receiptNo: string }; pendingEvent: PendingEvent }> => {
  const { auth, collectionId, reason, now } = params;

  const existing = await tx.collection.findUnique({ where: { id: collectionId } });
  if (!existing) {
    throw new NotFoundError('Collection not found');
  }

  // Same file + plan locks, in the same order, as posting — see
  // lockFileForFinancialMutation. Re-locking an already-locked row in the
  // same tx (correctCollection runs cancel then post) is a harmless no-op.
  await lockFileForFinancialMutation(tx, existing.fileId);
  // §13.1 — scope is judged by the collection's own file, after the lock.
  await assertFileInScope(tx, auth, existing.fileId);
  // Lock the collection itself too (last in the hierarchy), to serialise
  // concurrent cancel attempts.
  await tx.$queryRaw`SELECT id FROM "Collection" WHERE id = ${collectionId}::uuid FOR UPDATE`;

  const collection = await tx.collection.findUniqueOrThrow({ where: { id: collectionId } });
  if (collection.cancelledAt) {
    throw new DomainError('COLLECTION_ALREADY_CANCELLED', 'This collection has already been cancelled');
  }
  // A down payment is part of the plan's own arithmetic: INV-1 says
  // downPayment + Σ installments = total, and the installments were sized to
  // cover only total − downPayment. Reversing it would leave that gap
  // unfunded and unowed at once (and the file's ledger balance disagreeing
  // with its installments). It has no allocations to reverse either. Undoing
  // a down payment is a change to the plan — restructuring — not a
  // cancellation, so it is refused here (which also covers correction).
  if (collection.isDownPayment) {
    throw new DomainError(
      'DOWN_PAYMENT_NOT_CANCELLABLE',
      'A down payment cannot be cancelled or corrected; changing it requires restructuring the plan',
    );
  }

  // Money moved out of an advance, not new cash: cancelling it would have to
  // put the money back into the advance and so reach across files. Refused;
  // an accountant handles it (§9).
  if (collection.fundedByAdvanceId) {
    throw new DomainError(
      'ADVANCE_FUNDED_COLLECTION_NOT_CANCELLABLE',
      'This collection applied a customer advance; it cannot be cancelled here',
    );
  }

  // An overpayment's remainder was banked as an advance. Cancelling the
  // payment must void that advance — but only if none of it has been used
  // or refunded; otherwise the reversal would cascade into another file or
  // a refund that already went out. Refused then (§9). Locked after the
  // collection: the global order is file → plan → collection → advance.
  await tx.$queryRaw`SELECT id FROM "CustomerAdvance" WHERE "sourceCollectionId" = ${collectionId}::uuid FOR UPDATE`;
  const bankedAdvances = await tx.customerAdvance.findMany({ where: { sourceCollectionId: collectionId } });
  const inUse = bankedAdvances.filter((a) => decimalToMinorUnits(a.usedAmount) > 0n);
  if (inUse.length > 0) {
    throw new DomainError(
      'COLLECTION_ADVANCE_IN_USE',
      'Part of this payment was banked as an advance that has since been applied or refunded; it cannot be cancelled here',
    );
  }

  const file = await tx.receivableFile.findUniqueOrThrow({ where: { id: collection.fileId } });
  // A written-off file owes nothing and keeps nothing open (check 8): money
  // the write-off already closed cannot become owed again here. An
  // accountant handles it (§9).
  if (file.status === 'WRITTEN_OFF') {
    throw new DomainError('FILE_WRITTEN_OFF', 'The debt of this file has been written off; its collections cannot be cancelled or corrected');
  }
  const plan = await tx.installmentPlan.findFirst({ where: { fileId: collection.fileId, status: 'ACTIVE' } });
  if (!plan) {
    throw new DomainError('NO_ACTIVE_PLAN', 'File has no ACTIVE installment plan');
  }

  const originalAllocations = await tx.collectionAllocation.findMany({
    where: { collectionId, isReversal: false },
    include: { installment: { select: { planId: true, seq: true, dueDate: true } } },
  });
  // A vade change, debt reduction or write-off superseded the plan this
  // payment was allocated to (§24): the paid lines stay on that version.
  // Cancelling it makes what it paid owed again — a new plan version
  // (COLLECTION_REVERSAL) adds it back as open (client, 2026-11-01, domain
  // reinstateLines). §16's cancellation fields are set exactly as for any
  // cancellation; no approval — a consequence, not a request.
  const onActivePlan = originalAllocations.filter((a) => a.installment.planId === plan.id);
  const onSupersededPlans = originalAllocations.filter((a) => a.installment.planId !== plan.id);

  await tx.collection.update({
    where: { id: collectionId },
    data: { cancelledAt: now, cancelledById: auth.userId, cancellationNote: reason },
  });

  if (originalAllocations.length > 0) {
    await tx.collectionAllocation.createMany({
      data: originalAllocations.map((a) => ({
        collectionId,
        installmentId: a.installmentId,
        amount: a.amount.negated(),
        isReversal: true,
      })),
    });
  }

  const originalLedgerEntry = await tx.ledgerEntry.findFirst({
    where: { sourceType: 'Collection', sourceId: collectionId, entryType: 'COLLECTION' },
    orderBy: { createdAt: 'asc' },
  });

  // Each REVERSAL mirrors exactly the entry it reverses (§5): the COLLECTION
  // credit (the allocated share), and the ADVANCE_IN credit of each advance
  // banked from this payment — which is voided, so it can never be spent.
  if (originalLedgerEntry) {
    await tx.ledgerEntry.create({
      data: {
        customerId: collection.customerId,
        fileId: collection.fileId,
        entryDate: now,
        entryType: 'REVERSAL',
        debit: originalLedgerEntry.credit,
        currency: collection.currency,
        description: `Reversal of collection ${collection.receiptNo}: ${reason}`,
        sourceType: 'Collection',
        sourceId: collectionId,
        reversesId: originalLedgerEntry.id,
      },
    });
  }
  const advanceInEntries = await tx.ledgerEntry.findMany({
    where: { sourceType: 'Collection', sourceId: collectionId, entryType: 'ADVANCE_IN' },
  });
  for (const entry of advanceInEntries) {
    await tx.ledgerEntry.create({
      data: {
        customerId: collection.customerId,
        fileId: entry.fileId,
        entryDate: now,
        entryType: 'REVERSAL',
        debit: entry.credit,
        currency: entry.currency,
        description: `Reversal of advance banked from collection ${collection.receiptNo}: ${reason}`,
        sourceType: 'Collection',
        sourceId: collectionId,
        reversesId: entry.id,
      },
    });
  }
  if (bankedAdvances.length > 0) {
    await tx.customerAdvance.updateMany({
      where: { id: { in: bankedAdvances.map((a) => a.id) } },
      data: { voidedAt: now },
    });
  }

  await recomputeInstallmentsAndFile(tx, {
    fileId: collection.fileId,
    planId: plan.id,
    deltas: onActivePlan.map((a) => ({
      installmentId: a.installmentId,
      delta: -decimalToMinorUnits(a.amount),
    })),
    effectiveDate: now,
    today: istanbulDate(now),
    allowFileReopen: true,
  });

  const reversal =
    onSupersededPlans.length > 0
      ? await reinstateOnNewVersion(tx, { auth, fileId: collection.fileId, receiptNo: collection.receiptNo, reason, allocations: onSupersededPlans, now, trace: params.trace, meta: params.meta })
      : null;

  await writeAuditLog(tx, params.trace, {
    userId: auth.userId,
    action: 'collection.cancel',
    entityType: 'Collection',
    entityId: collectionId,
    oldValue: { cancelledAt: null },
    newValue: {
      voidedAdvances: bankedAdvances.map((a) => ({ id: a.id, amount: decimalToMinorUnits(a.amount).toString() })),
      cancelledAt: now.toISOString(),
      reason,
      reversedAllocations: originalAllocations.map((a) => ({
        installmentId: a.installmentId,
        amount: decimalToMinorUnits(a.amount).toString(),
      })),
      // Paid on a superseded version: owed again on a new version.
      ...(reversal ? { reinstatedOnPlanId: reversal.planId, reinstatedAmount: reversal.amount.toString() } : {}),
    },
    ip: params.meta.ip,
    userAgent: params.meta.userAgent,
  });

  const pendingEvent: PendingEvent = {
    domainEvent: {
      type: 'CollectionCancelled',
      payload: { collectionId, fileId: collection.fileId, customerId: collection.customerId, reason },
    },
    aggregateId: collectionId,
    requestId: params.trace?.requestId,
  };

  return { collection: { id: collectionId, fileId: collection.fileId, receiptNo: collection.receiptNo }, pendingEvent };
};

export const cancelCollection = async (
  auth: AuthContext,
  collectionId: string,
  reason: string,
  trace: TraceContext | undefined,
  meta: { ip: string | null; userAgent: string | null },
  now: Date,
): Promise<{ collectionId: string; cancelledAt: Date }> => {
  assertCollectionAccess(auth);
  // CANCEL_COLLECTION + the COLLECTION_CANCEL grant, as at the route.
  await authorizeOperation(auth, 'CANCEL_COLLECTION', meta, now);

  const result = await prisma.$transaction(
    async (tx) => cancelCollectionCore(tx, { auth, collectionId, reason, now, trace, meta }),
    { isolationLevel: 'ReadCommitted', timeout: 10_000 },
  );

  await persistAndEmitEvent(result.pendingEvent);
  return { collectionId, cancelledAt: now };
};

// ══════════ Correction — cancel + post-new in ONE transaction, linked by
// replacesId — §17. ══════════
export const correctCollection = async (
  auth: AuthContext,
  fileId: string,
  collectionId: string,
  reason: string,
  input: PostCollectionInput,
  idempotencyKey: string,
  trace: TraceContext | undefined,
  meta: { ip: string | null; userAgent: string | null },
  now: Date,
): Promise<CollectionDto> => {
  assertCollectionAccess(auth);
  // A correction performs a cancellation: CANCEL_COLLECTION + the
  // COLLECTION_CANCEL grant, as at the route.
  await authorizeOperation(auth, 'CANCEL_COLLECTION', meta, now);

  const result = await prisma.$transaction(
    async (tx) => {
      // If the replacement offsets to a second file, take both file locks now,
      // in id order, before the cancellation locks this file — the same rule
      // postCollectionCore follows, applied to the whole correction.
      if (input.remainderDisposition?.kind === 'OFFSET' && input.remainderDisposition.targetFileId !== fileId) {
        for (const id of [fileId, input.remainderDisposition.targetFileId].sort()) {
          await lockFileForFinancialMutation(tx, id);
        }
      }
      const cancellation = await cancelCollectionCore(tx, { auth, collectionId, reason, now, trace, meta });
      if (cancellation.collection.fileId !== fileId) {
        throw new DomainError('COLLECTION_NOT_IN_FILE', 'Collection does not belong to the specified file');
      }

      const posting = await postCollectionCore(tx, {
        auth,
        fileId,
        input,
        idempotencyKey,
        now,
        trace,
        meta,
        replacesId: collectionId,
        correctionReason: reason,
      });

      await writeAuditLog(tx, trace, {
        userId: auth.userId,
        action: 'collection.correct',
        entityType: 'Collection',
        entityId: posting.dto.id,
        newValue: { replacesId: collectionId, reason },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });

      return {
        dto: posting.dto,
        events: [cancellation.pendingEvent, posting.pendingEvent],
      };
    },
    { isolationLevel: 'ReadCommitted', timeout: 10_000 },
  );

  for (const event of result.events) {
    await persistAndEmitEvent(event);
  }
  return result.dto;
};
