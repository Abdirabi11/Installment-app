import type { ActivatePlanInput, CreatePlanInput } from '@alacak-takip/shared';
import {
  carryForward,
  checkTransition,
  deriveInstallmentStatus,
  fileTransitions,
  generateSchedule,
  planTransitions,
  type CustomLineInput,
  type FileCtx,
  type PlanCtx,
} from '@alacak-takip/domain';
import { Prisma, Role, type InstallmentPlan, type ReceivableFile } from '@prisma/client';

import { prisma } from '../db.js';
import { events, type DomainEvent } from '../events/events.js';
import type { TraceContext } from '../middlewares/traceContext.js';
import type { AuthContext } from '../security/authContext.js';
import { DomainError, ForbiddenError, NotFoundError } from '../security/errors.js';
import { writeAuditLog } from './audit.service.js';
import { authorizeAnyOperation, authorizeOperation } from './authorization.service.js';
import { fileScopeFilter } from './file.service.js';
import { istanbulDate, localDateToJsDate, toLocalDate } from './localDate.util.js';
import { decimalToMinorUnits, minorUnitsToDecimal } from './money.util.js';
import { assertFileInScope } from './scopeGuard.js';
import { generateReceiptNo } from './sequence.util.js';

const assertPlanAccess = (auth: AuthContext): void => {
  if (auth.role === Role.SYSTEM_ADMIN) {
    throw new ForbiddenError('SYSTEM_ADMIN has no financial/customer data access');
  }
};

// Client decision (2026-10-29): a file's FIRST plan is branch work
// (MANAGE_PLAN: branch staff and the GM — not Muhasebe); any plan for a
// file that already has, or had, an activated plan is a replacement —
// REPLACE_PLAN, ACCOUNTING / GENERAL_MANAGER only. "Had" counts: a plan cancelled with its file, or
// completed or superseded, keeps its activatedAt. Checked before the
// domain's own status rules, so branch staff get a 403 (audited) rather
// than learning anything from a 422; ACCOUNTING / GM then meet those rules
// unchanged (today a plan can only be added to, or activated on, a DRAFT
// file — replacing an active plan is Phase 2 restructuring).
const assertMayPlanFile = async (
  db: Prisma.TransactionClient,
  auth: AuthContext,
  file: ReceivableFile,
  meta: { ip: string | null; userAgent: string | null },
): Promise<void> => {
  const everActivated =
    file.status === 'ACTIVE' ||
    file.status === 'COMPLETED' ||
    file.status === 'WRITTEN_OFF' ||
    (await db.installmentPlan.count({ where: { fileId: file.id, activatedAt: { not: null } } })) > 0;
  await authorizeOperation(auth, everActivated ? 'REPLACE_PLAN' : 'MANAGE_PLAN', meta);
};

export type PlanDto = {
  id: string;
  fileId: string;
  version: number;
  planType: string;
  intervalType: string;
  fixedDueDay: number | null;
  installmentCount: number;
  status: string;
  activatedAt: Date | null;
  // INITIAL, or the change that created this version (DUE_DATE_CHANGE,
  // DEBT_REDUCTION, DEBT_WRITE_OFF, COLLECTION_REVERSAL) — the file page
  // names the version in force.
  changeKind: string;
  installments: Array<{
    id: string;
    seq: number;
    dueDate: Date;
    amount: string;
    paidAmount: string;
    status: string;
    // §8.1 Devreden Bakiye, minor units. carriedOut > 0: this installment's
    // remainder now falls due with installment carriedToSeq, on
    // carriedDueDate. carriedIn: earlier remainders owed with this one.
    carriedToSeq: number | null;
    carriedDueDate: Date | null;
    carriedOut: string;
    carriedIn: string;
  }>;
};

const toPlanDto = (
  plan: InstallmentPlan & {
    installments: Array<{
      id: string;
      seq: number;
      dueDate: Date;
      amount: Prisma.Decimal;
      paidAmount: Prisma.Decimal;
      status: string;
    }>;
  },
): PlanDto => {
  // Derived from the same figures as the cached carriedDueDate (the carry
  // is never stored as money), so the screen always matches status/aging.
  const carry = carryForward(
    plan.installments.map((i) => ({
      id: i.id,
      seq: i.seq,
      dueDate: toLocalDate(i.dueDate),
      amount: decimalToMinorUnits(i.amount),
      paidAmount: decimalToMinorUnits(i.paidAmount),
      cancelled: i.status === 'CANCELLED',
    })),
  );
  return {
    id: plan.id,
    fileId: plan.fileId,
    version: plan.version,
    planType: plan.planType,
    intervalType: plan.intervalType,
    fixedDueDay: plan.fixedDueDay,
    installmentCount: plan.installmentCount,
    status: plan.status,
    activatedAt: plan.activatedAt,
    changeKind: plan.changeKind,
    installments: plan.installments.map((i) => {
      const entry = carry.get(i.id);
      return {
        id: i.id,
        seq: i.seq,
        dueDate: i.dueDate,
        amount: decimalToMinorUnits(i.amount).toString(),
        paidAmount: decimalToMinorUnits(i.paidAmount).toString(),
        status: i.status,
        carriedToSeq: entry?.carriedToSeq ?? null,
        carriedDueDate: entry?.carriedToId ? localDateToJsDate(entry.effectiveDueDate) : null,
        carriedOut: (entry?.carriedOut ?? 0n).toString(),
        carriedIn: (entry?.carriedIn ?? 0n).toString(),
      };
    }),
  };
};

// Generates the schedule (pure, domain layer) and persists it as a new
// DRAFT plan. INV-1 is deliberately NOT checked here — a draft may not sum
// correctly yet while the operator iterates; it is enforced at activation.
export const createPlan = async (
  auth: AuthContext,
  fileId: string,
  input: CreatePlanInput,
  trace: TraceContext | undefined,
  meta: { ip: string | null; userAgent: string | null },
): Promise<PlanDto> => {
  assertPlanAccess(auth);
  // Either tier, as at the route; assertMayPlanFile below enforces the one
  // this file needs.
  await authorizeAnyOperation(auth, ['MANAGE_PLAN', 'REPLACE_PLAN'], meta);
  // §13.1. Not under a lock: this only writes a DRAFT plan — no money moves
  // until activatePlan, which re-checks scope under the file lock.
  await assertFileInScope(prisma, auth, fileId);

  const file = await prisma.receivableFile.findUnique({ where: { id: fileId } });
  if (!file) {
    throw new NotFoundError('Receivable file not found');
  }
  await assertMayPlanFile(prisma, auth, file, meta);
  if (file.status !== 'DRAFT') {
    throw new DomainError('FILE_NOT_DRAFT', 'A plan can only be added to a DRAFT file');
  }

  // LocalDateInput (shared schema) and the domain's LocalDate are
  // structurally identical ({year, month, day}) — no conversion needed.
  const customLines: CustomLineInput[] | undefined = input.customLines?.map((l) => ({
    dueDate: l.dueDate,
    amount: l.amount,
  }));

  const scheduleResult = generateSchedule({
    totalAmount: decimalToMinorUnits(file.totalAmount),
    downPayment: decimalToMinorUnits(file.downPayment),
    planType: input.planType,
    count: input.count,
    intervalType: input.intervalType,
    firstDueDate: input.firstDueDate,
    ...(input.fixedDueDay !== undefined ? { fixedDueDay: input.fixedDueDay } : {}),
    ...(customLines !== undefined ? { customLines } : {}),
  });

  if (!scheduleResult.ok) {
    throw new DomainError(scheduleResult.error.code, scheduleResult.error.message);
  }

  const plan = await prisma.$transaction(async (tx) => {
    const maxVersion = await tx.installmentPlan.aggregate({ where: { fileId }, _max: { version: true } });
    const version = (maxVersion._max.version ?? 0) + 1;

    const created = await tx.installmentPlan.create({
      data: {
        fileId,
        version,
        planType: input.planType,
        intervalType: input.intervalType,
        installmentCount: input.count,
        ...(input.fixedDueDay !== undefined ? { fixedDueDay: input.fixedDueDay } : {}),
        installments: {
          create: scheduleResult.value.map((line) => ({
            seq: line.seq,
            dueDate: localDateToJsDate(line.dueDate),
            amount: minorUnitsToDecimal(line.amount),
          })),
        },
      },
      include: { installments: { orderBy: { seq: 'asc' } } },
    });

    await writeAuditLog(tx, trace, {
      userId: auth.userId,
      action: 'plan.create',
      entityType: 'InstallmentPlan',
      entityId: created.id,
      newValue: {
        fileId,
        version,
        planType: input.planType,
        intervalType: input.intervalType,
        installmentCount: input.count,
      },
      ip: meta.ip,
      userAgent: meta.userAgent,
    });

    return created;
  });

  return toPlanDto(plan);
};

// There was no way to fetch a file's plan+installments after creating it —
// only POST (create) and POST .../activate existed. The file detail screen
// needs this to render the installment table (with per-line status/
// paidAmount, now included in PlanDto above) without re-deriving it from
// the statement's ledger lines.
export const getActivePlan = async (auth: AuthContext, fileId: string): Promise<PlanDto> => {
  assertPlanAccess(auth);

  const file = await prisma.receivableFile.findFirst({ where: { id: fileId, ...fileScopeFilter(auth) } });
  if (!file) {
    throw new NotFoundError('Receivable file not found');
  }

  const plan = await prisma.installmentPlan.findFirst({
    where: { fileId, status: 'ACTIVE' },
    include: { installments: { orderBy: { seq: 'asc' } } },
  });
  if (!plan) {
    throw new NotFoundError('No active installment plan for this file');
  }

  return toPlanDto(plan);
};

// The file history (§24 "Eski plan geçmişte korunmalıdır", §41.3): every
// version that was ever in force, newest first — why it exists, who changed
// it (and, for a change request, who asked and who approved), the reason,
// and its lines. Same scope as the file.
export type PlanVersionDto = PlanDto & {
  changeReason: string | null;
  changedBy: { id: string; fullName: string | null } | null;
  supersedesId: string | null;
  changeRequest: {
    id: string;
    kind: string;
    status: string;
    reason: string;
    requestedBy: { id: string; fullName: string | null };
    requestedAt: Date;
    decidedBy: { id: string; fullName: string | null } | null;
    decidedAt: Date | null;
  } | null;
};

export const listPlanVersions = async (auth: AuthContext, fileId: string): Promise<PlanVersionDto[]> => {
  assertPlanAccess(auth);
  const file = await prisma.receivableFile.findFirst({ where: { id: fileId, ...fileScopeFilter(auth) }, select: { id: true } });
  if (!file) {
    throw new NotFoundError('Receivable file not found');
  }
  const plans = await prisma.installmentPlan.findMany({
    where: { fileId, activatedAt: { not: null } },
    include: { installments: { orderBy: { seq: 'asc' } }, changeRequest: true },
    orderBy: { version: 'desc' },
  });
  const userIds = [
    ...new Set(
      plans.flatMap((p) => [p.changedById, p.changeRequest?.requestedById ?? null, p.changeRequest?.decidedById ?? null]).filter((id): id is string => id !== null),
    ),
  ];
  const users = userIds.length > 0 ? await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, fullName: true } }) : [];
  const name = (id: string): { id: string; fullName: string | null } => ({ id, fullName: users.find((u) => u.id === id)?.fullName ?? null });
  return plans.map((p) => ({
    ...toPlanDto(p),
    changeReason: p.changeReason,
    changedBy: p.changedById ? name(p.changedById) : null,
    supersedesId: p.supersedesId,
    changeRequest: p.changeRequest
      ? {
          id: p.changeRequest.id,
          kind: p.changeRequest.kind,
          status: p.changeRequest.status,
          reason: p.changeRequest.reason,
          requestedBy: name(p.changeRequest.requestedById),
          requestedAt: p.changeRequest.requestedAt,
          decidedBy: p.changeRequest.decidedById ? name(p.changeRequest.decidedById) : null,
          decidedAt: p.changeRequest.decidedAt,
        }
      : null,
  }));
};

// The highly critical activation transaction — INV-1 gate. §9.1, §10.
export const activatePlan = async (
  auth: AuthContext,
  fileId: string,
  planId: string,
  input: ActivatePlanInput,
  trace: TraceContext | undefined,
  meta: { ip: string | null; userAgent: string | null },
  now: Date,
): Promise<PlanDto> => {
  assertPlanAccess(auth);
  await authorizeAnyOperation(auth, ['MANAGE_PLAN', 'REPLACE_PLAN'], meta, now);

  const plan = await prisma.$transaction(async (tx) => {
    // Pessimistic row lock — serialises all activation attempts on this
    // file so two concurrent activations can never both succeed — §9.1.
    // Explicit ::uuid cast — Prisma binds interpolated params as `text` by
    // default, and Postgres has no implicit uuid = text operator.
    await tx.$queryRaw`SELECT id FROM "ReceivableFile" WHERE id = ${fileId}::uuid FOR UPDATE`;
    // §13.1 — after the lock, so the scope checked is the scope that commits.
    await assertFileInScope(tx, auth, fileId);

    const file = await tx.receivableFile.findUnique({ where: { id: fileId } });
    if (!file) {
      throw new NotFoundError('Receivable file not found');
    }
    await assertMayPlanFile(tx, auth, file, meta);

    const existing = await tx.installmentPlan.findUnique({
      where: { id: planId },
      include: { installments: { orderBy: { seq: 'asc' } } },
    });
    if (!existing || existing.fileId !== fileId) {
      throw new NotFoundError('Installment plan not found');
    }

    // INV-1: downPayment + Σ installments === totalAmount, exact integer
    // equality, no tolerance epsilon — §4.1.
    const installmentTotal = existing.installments.reduce(
      (sum, i) => sum + decimalToMinorUnits(i.amount),
      0n,
    );
    const downPayment = decimalToMinorUnits(file.downPayment);
    const totalAmount = decimalToMinorUnits(file.totalAmount);
    const inv1Satisfied = downPayment + installmentTotal === totalAmount;

    const planCtx: PlanCtx = { inv1Satisfied, balanceIsZero: false, restructureApproved: false };
    const planDecision = checkTransition(planTransitions, existing.status, 'ACTIVE', planCtx, true);
    if (!planDecision.allowed) {
      if (planDecision.reason === 'GUARD_FAILED' && planDecision.guardError) {
        throw new DomainError(planDecision.guardError.code, planDecision.guardError.message);
      }
      throw new DomainError(
        'PLAN_TRANSITION_DENIED',
        `Cannot activate plan from status ${existing.status}: ${planDecision.reason}`,
      );
    }

    // The file transitions DRAFT -> ACTIVE precisely because this plan is
    // becoming ACTIVE, so hasActivePlan reflects the post-activation state.
    const fileCtx: FileCtx = {
      hasActivePlan: true,
      balance: totalAmount,
      collectionsPostedCount: 0,
      newDebtAdded: false,
    };
    const fileDecision = checkTransition(fileTransitions, file.status, 'ACTIVE', fileCtx, true);
    if (!fileDecision.allowed) {
      throw new DomainError(
        'FILE_TRANSITION_DENIED',
        `Cannot activate file from status ${file.status}: ${fileDecision.reason}`,
      );
    }

    // §5 ledger: the debt itself. One DEBT debit for the file's whole
    // totalAmount, written as the file goes DRAFT -> ACTIVE (which happens
    // once — the transition above refuses any other starting state), in this
    // transaction, before the down payment's credit so the statement opens on
    // the debt. Without it a file's statement started at 0 and ran negative
    // with every payment, and the ledger could not say what a file owes on
    // its own (§12.3 "ledger debits minus credits equals derived open
    // balance" — reconciliation's FILE_LEDGER_BALANCE now reads this line).
    await tx.ledgerEntry.create({
      data: {
        customerId: file.customerId,
        fileId,
        entryDate: now,
        entryType: 'DEBT',
        debit: minorUnitsToDecimal(totalAmount),
        currency: file.currency,
        description: `Debt: ${file.fileNo}`,
        sourceType: 'ReceivableFile',
        sourceId: fileId,
        createdAt: now, // the activation instant — at or before anything else this transaction books
      },
    });

    let downPaymentCollectionId: string | null = null;
    if (downPayment > 0n) {
      if (!input.downPaymentMethod) {
        throw new DomainError('DOWN_PAYMENT_METHOD_REQUIRED', 'downPaymentMethod is required when downPayment > 0');
      }

      const receiptNo = await generateReceiptNo(tx, now);
      const collection = await tx.collection.create({
        data: {
          receiptNo,
          fileId,
          customerId: file.customerId,
          amount: minorUnitsToDecimal(downPayment),
          currency: file.currency,
          paidAt: now,
          method: input.downPaymentMethod,
          isDownPayment: true,
          description: 'Down payment on plan activation',
          createdById: auth.userId,
          ...(input.downPaymentAccountId !== undefined ? { accountId: input.downPaymentAccountId } : {}),
        },
      });
      downPaymentCollectionId = collection.id;

      // No CollectionAllocation rows, by design and permanently: installments
      // only cover totalAmount - downPayment (INV-1), so there is no
      // installment for a down payment to be allocated to. It is a real
      // Collection (isDownPayment) plus its COLLECTION ledger credit, and
      // nightly reconciliation expects exactly zero allocations for it.

      await tx.ledgerEntry.create({
        data: {
          customerId: file.customerId,
          fileId,
          entryDate: now,
          entryType: 'COLLECTION',
          credit: minorUnitsToDecimal(downPayment),
          currency: file.currency,
          description: 'Down payment',
          sourceType: 'Collection',
          sourceId: collection.id,
        },
      });
    }

    // Installments are created PENDING, but the status column is a cache of
    // deriveInstallmentStatus (§8) — correct from the moment the plan is live,
    // not only after the next 00:05 sweep. A first due date of today is
    // DUE_TODAY; a backdated one (migrated debt, a CUSTOM line in the past)
    // is already OVERDUE. Nothing is paid yet: the down payment is outside
    // the installments and has no allocations.
    const today = istanbulDate(now);
    for (const installment of existing.installments) {
      const status = deriveInstallmentStatus({
        amount: decimalToMinorUnits(installment.amount),
        paidAmount: decimalToMinorUnits(installment.paidAmount),
        dueDate: toLocalDate(installment.dueDate),
        firstAllocationDate: null,
        today,
        cancelled: false,
      });
      if (status !== installment.status) {
        await tx.installment.update({ where: { id: installment.id }, data: { status } });
      }
    }

    const activated = await tx.installmentPlan.update({
      where: { id: planId },
      data: { status: 'ACTIVE', activatedAt: now, activatedById: auth.userId },
      include: { installments: { orderBy: { seq: 'asc' } } },
    });

    await tx.receivableFile.update({ where: { id: fileId }, data: { status: 'ACTIVE' } });

    // INV-8: audit write inside the same transaction as the mutation.
    await writeAuditLog(tx, trace, {
      userId: auth.userId,
      action: 'plan.activate',
      entityType: 'InstallmentPlan',
      entityId: planId,
      newValue: {
        fileId,
        installmentCount: existing.installments.length,
        downPayment: downPayment.toString(),
        downPaymentCollectionId,
      },
      ip: meta.ip,
      userAgent: meta.userAgent,
    });

    // §11.1 — collected here, persisted to DomainEventLog and emitted only
    // after commit (never inside the transaction — an event for a
    // rolled-back transaction is a lie). Matches collection.service.ts's
    // pattern now that the real emitter (Sprint 6) exists.
    const pendingEvent: DomainEvent = {
      type: 'PlanActivated',
      payload: { planId, fileId, installmentCount: existing.installments.length },
    };

    return { activated, pendingEvent };
  });

  await prisma.domainEventLog.create({
    data: {
      eventType: plan.pendingEvent.type,
      aggregateId: planId,
      payload: plan.pendingEvent.payload as Prisma.InputJsonValue,
      ...(trace?.requestId !== undefined ? { requestId: trace.requestId } : {}),
    },
  });
  events.emit(plan.pendingEvent);

  return toPlanDto(plan.activated);
};
