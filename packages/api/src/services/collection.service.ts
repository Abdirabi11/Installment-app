import type { PostCollectionInput, RemainderDispositionInput, SearchCollectionInput } from '@alacak-takip/shared';
import {
  allocate,
  carryForward,
  checkCollectionControls,
  checkTransition,
  deriveInstallmentStatus,
  fileTransitions,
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
import { fileScopeFilter } from './file.service.js';
import { calendarDayRange, istanbulDate, localDateToJsDate, toLocalDate } from './localDate.util.js';
import { decimalToMinorUnits, minorUnitsToDecimal } from './money.util.js';
import { assertFileInScope } from './scopeGuard.js';
import { generateReceiptNo } from './sequence.util.js';

const assertCollectionAccess = (auth: AuthContext): void => {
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
      
      
      
      
      await assertFileInScope(tx, params.auth, params.disposition.targetFileId);
      
      
      
      
      
      
      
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


const COLLECTION_LIMITS = {
  backdateWindowDays: env.BACKDATE_WINDOW_DAYS,
  maxCollectionAmount: BigInt(env.COLLECTION_MAX_TRY) * 100n,
  staffOverpaymentLimit: BigInt(env.STAFF_OVERPAYMENT_LIMIT_TRY) * 100n,
};


const SUPERVISOR_ROLES: ReadonlySet<Role> = new Set([Role.BRANCH_MANAGER, Role.ACCOUNTING, Role.GENERAL_MANAGER]);



















export const lockFileForFinancialMutation = async (tx: Prisma.TransactionClient, fileId: string): Promise<void> => {
  await tx.$queryRaw`SELECT id FROM "ReceivableFile" WHERE id = ${fileId}::uuid FOR NO KEY UPDATE`;
  await tx.$queryRaw`
    SELECT id FROM "InstallmentPlan"
    WHERE "fileId" = ${fileId}::uuid AND status = 'ACTIVE'
    FOR UPDATE`;
};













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



export const recomputeInstallmentsAndFile = async (
  tx: Prisma.TransactionClient,
  params: {
    fileId: string;
    planId: string;
    deltas: readonly { installmentId: string; delta: bigint }[]; 
    effectiveDate: Date;
    today: LocalDate;
    allowFileReopen: boolean; 
  },
): Promise<void> => {
  if (params.deltas.length === 0) {
    return;
  }

  const affectedIds = params.deltas.map((d) => d.installmentId);
  
  
  
  const installments = await tx.installment.findMany({ where: { planId: params.planId } });

  
  
  
  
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

    
    
    
    const firstAllocDate = firstAllocationDateByInstallment.get(row.id) ?? params.effectiveDate;
    const status = deriveInstallmentStatus({
      amount: decimalToMinorUnits(row.amount),
      paidAmount: paid,
      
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
    return;
  }

  if (balance > 0n && file.status === 'COMPLETED' && params.allowFileReopen) {
    
    
    
    
    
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






export type CollectionListItem = {
  id: string;
  receiptNo: string;
  fileId: string;
  fileNo: string;
  customerId: string;
  customerName: string; 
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




export const searchCollections = async (auth: AuthContext, query: SearchCollectionInput): Promise<CollectionSearchResult> => {
  assertCollectionAccess(auth);

  const paid = calendarDayRange(query);
  const where: Prisma.CollectionWhereInput = {
    
    file: { AND: [fileScopeFilter(auth), ...(query.branchId ? [{ branchId: query.branchId }] : [])] },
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
    
    correctionReason?: string;
  },
): Promise<{ dto: CollectionDto; pendingEvent: PendingEvent }> => {
  const { auth, fileId, input, idempotencyKey, now } = params;

  
  
  
  const offsetTarget = input.remainderDisposition?.kind === 'OFFSET' ? input.remainderDisposition.targetFileId : undefined;
  if (offsetTarget === fileId) {
    throw new DomainError('OFFSET_TARGET_INVALID', 'An overpayment cannot be offset to the file it was paid on');
  }
  for (const id of [fileId, ...(offsetTarget ? [offsetTarget] : [])].sort()) {
    await lockFileForFinancialMutation(tx, id);
  }
  
  
  await assertFileInScope(tx, auth, fileId);

  const file = await tx.receivableFile.findUnique({ where: { id: fileId } });
  if (!file) {
    throw new NotFoundError('Receivable file not found');
  }
  
  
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

  
  const snapshot: InstallmentSnapshot[] = plan.installments.map((i) => ({
    id: i.id,
    seq: i.seq,
    dueDate: toLocalDate(i.dueDate),
    amount: decimalToMinorUnits(i.amount),
    paidAmount: decimalToMinorUnits(i.paidAmount),
  }));
  const today = istanbulDate(now);

  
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

  
  
  
  
  const controls = checkCollectionControls({
    amount: input.amount,
    remainder,
    disposition: input.remainderDisposition?.kind ?? null,
    paidAt: input.paidAt,
    today: istanbulDate(now),
    fileOpenedOn: istanbulDate(plan.activatedAt ?? file.openedAt),
    authority: SUPERVISOR_ROLES.has(auth.role) ? 'SUPERVISOR' : 'STAFF',
    backdateReason: input.backdateReason ?? params.correctionReason ?? null,
    limits: COLLECTION_LIMITS,
  });
  if (!controls.ok) {
    throw new DomainError(controls.error.code, controls.error.message);
  }
  const backdated = controls.value.backdatedDays > env.BACKDATE_WINDOW_DAYS;

  
  if (remainder > 0n && !input.remainderDisposition) {
    throw new DomainError(
      'REMAINDER_DISPOSITION_REQUIRED',
      `Remainder of ${remainder} requires a disposition (ADVANCE, REFUND, or OFFSET)`,
    );
  }

  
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

  const result = await prisma.$transaction(
    async (tx) => postCollectionCore(tx, { auth, fileId, input, idempotencyKey, now, trace, meta }),
    { isolationLevel: 'ReadCommitted', timeout: 10_000 },
  );

  await persistAndEmitEvent(result.pendingEvent);
  return result.dto;
};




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

  
  
  
  await lockFileForFinancialMutation(tx, existing.fileId);
  
  await assertFileInScope(tx, auth, existing.fileId);
  
  
  await tx.$queryRaw`SELECT id FROM "Collection" WHERE id = ${collectionId}::uuid FOR UPDATE`;

  const collection = await tx.collection.findUniqueOrThrow({ where: { id: collectionId } });
  if (collection.cancelledAt) {
    throw new DomainError('COLLECTION_ALREADY_CANCELLED', 'This collection has already been cancelled');
  }
  
  
  
  
  
  
  
  if (collection.isDownPayment) {
    throw new DomainError(
      'DOWN_PAYMENT_NOT_CANCELLABLE',
      'A down payment cannot be cancelled or corrected; changing it requires restructuring the plan',
    );
  }

  
  
  
  if (collection.fundedByAdvanceId) {
    throw new DomainError(
      'ADVANCE_FUNDED_COLLECTION_NOT_CANCELLABLE',
      'This collection applied a customer advance; it cannot be cancelled here',
    );
  }

  
  
  
  
  
  await tx.$queryRaw`SELECT id FROM "CustomerAdvance" WHERE "sourceCollectionId" = ${collectionId}::uuid FOR UPDATE`;
  const bankedAdvances = await tx.customerAdvance.findMany({ where: { sourceCollectionId: collectionId } });
  const inUse = bankedAdvances.filter((a) => decimalToMinorUnits(a.usedAmount) > 0n);
  if (inUse.length > 0) {
    throw new DomainError(
      'COLLECTION_ADVANCE_IN_USE',
      'Part of this payment was banked as an advance that has since been applied or refunded; it cannot be cancelled here',
    );
  }

  const plan = await tx.installmentPlan.findFirst({ where: { fileId: collection.fileId, status: 'ACTIVE' } });
  if (!plan) {
    throw new DomainError('NO_ACTIVE_PLAN', 'File has no ACTIVE installment plan');
  }

  const originalAllocations = await tx.collectionAllocation.findMany({
    where: { collectionId, isReversal: false },
  });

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
    deltas: originalAllocations.map((a) => ({
      installmentId: a.installmentId,
      delta: -decimalToMinorUnits(a.amount),
    })),
    effectiveDate: now,
    today: istanbulDate(now),
    allowFileReopen: true,
  });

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

  const result = await prisma.$transaction(
    async (tx) => cancelCollectionCore(tx, { auth, collectionId, reason, now, trace, meta }),
    { isolationLevel: 'ReadCommitted', timeout: 10_000 },
  );

  await persistAndEmitEvent(result.pendingEvent);
  return { collectionId, cancelledAt: now };
};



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

  const result = await prisma.$transaction(
    async (tx) => {
      
      
      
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
