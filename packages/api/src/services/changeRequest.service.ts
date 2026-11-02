import { randomUUID } from 'node:crypto';

import {
  changeTotals,
  classifyDueDateChange,
  linesTotal,
  overdueTotal,
  rebaseDueDateChange,
  reduceLines,
  rescheduleLines,
  writeOffLines,
  type DueDateChangeLine,
  type LocalDate,
  type PlanLine,
  type ReductionDistribution,
} from '@alacak-takip/domain';
import {
  CHANGE_REQUEST_KIND_LABELS,
  changeRequestSnapshotSchema,
  storedChangeRequestPayloadSchema,
  type ApprovalMode,
  type ApproveChangeRequestInput,
  NO_APPROVER_AVAILABLE_MESSAGE,
  type ChangeRequestApproverAvailabilityDto,
  type ChangeRequestDecisionResult,
  type ChangeRequestDetailDto,
  type ChangeRequestDto,
  type ChangeRequestKind,
  type ChangeRequestListDto,
  type ChangeRequestPreviewDto,
  type ChangeRequestPreviewInput,
  type ChangeRequestSnapshot,
  type CreateChangeRequestInput,
  type ListChangeRequestsQuery,
  type RejectChangeRequestInput,
  type StoredChangeRequestPayload,
} from '@alacak-takip/shared';
import { Prisma, Role, type ChangeRequest, type InstallmentPlan, type ReceivableFile, type StaffNotification } from '@prisma/client';
import { z } from 'zod';

import { prisma } from '../db.js';
import { events, type DomainEvent } from '../events/events.js';
import type { TraceContext } from '../middlewares/traceContext.js';
import { emitToUser } from '../realtime/emitter.js';
import type { AuthContext } from '../security/authContext.js';
import { BadRequestError, ConflictError, DomainError, ForbiddenError, NotFoundError } from '../security/errors.js';
import { APPROVE_OPERATION, OPERATIONS, REQUEST_OPERATION, rolesEligibleForPermission, type OperationKey } from '../security/rbac.js';
import { writeAuditLog } from './audit.service.js';
import { authorizeOperation } from './authorization.service.js';
import { lockFileForFinancialMutation } from './collection.service.js';
import { fileScopeFilter } from './file.service.js';
import { istanbulDate } from './localDate.util.js';
import { decimalToMinorUnits, minorUnitsToDecimal } from './money.util.js';
import {
  createDecidedNotification,
  isoDay,
  lineDtos,
  openLinesOfPlan,
  readActivePlan,
  supersedeWithVersion,
  type PlanWithInstallments,
} from './planVersion.service.js';
import { assertFileInScope } from './scopeGuard.js';
import { readDueDateChangeFreeDays } from './settings.service.js';
import { toStaffNotificationDto } from './staffNotification.service.js';

// ══════════ Change requests — vade değiştirme, borç azaltma, borç silme ══════════
// Spec §25 pattern ("talep oluşturur … Yetkili yönetici: Onayla / Reddet"),
// §34, §35; client decisions 2026-11-01. A holder of the request grant
// (DUE_DATE_CHANGE / DEBT_REDUCE / DEBT_WRITE_OFF) files a request with a
// Gerekçe; it is applied only when a holder of the matching *_APPROVE grant
// approves it — or at once when the requester holds that grant themselves
// ("Talep eden onay yetkilisidir"), or, for a vade change, when every
// changed line moves earlier or later by at most DUE_DATE_CHANGE_FREE_DAYS.
//
// Applying never edits the plan (§24): it creates a new version (planVersion
// .service) and, for a reduction / write-off, a DISCOUNT / WRITE_OFF ledger
// line sourced from a DebtAdjustment. Approval re-validates against the file
// as it is THEN, under the file lock: a collection posted meanwhile is taken
// into account; a replaced plan or a closed file makes the request STALE.
//
// Every write: route + service authorization (authorizeOperation), §13.1
// scope on the file after the lock, the audit row in the same transaction
// (INV-8) with IP and user agent, notifications (§39) as rows in the same
// transaction, pushed over the socket after commit.

type Meta = { ip: string | null; userAgent: string | null };
type Tx = Prisma.TransactionClient;
type Db = Tx | typeof prisma;

// legalStatus values under which the file is in a lawyer's hands. §41.14:
// "Hukuka aktarılan dosyanın finansal hareketleri devam edebilmelidir" —
// never a reason to refuse; shown as a warning and kept in the audit row.
const LEGAL_FOLLOW_UP = new Set(['TRANSFERRED', 'IN_PROCEEDINGS']);
const isLegalFollowUp = (file: Pick<ReceivableFile, 'legalStatus'>): boolean => LEGAL_FOLLOW_UP.has(file.legalStatus);

// Whether a requester who holds the approve grant applies their own request
// at once. Yes for these three (client, 2026-11-01). Yapılandırma, when it
// is built, is four-eyes (client, 2026-09-29: a GM cannot approve their own
// restructuring) — this framework must keep that.
const SELF_APPROVAL_ALLOWED: Readonly<Record<ChangeRequest['kind'], boolean>> = {
  DUE_DATE_CHANGE: true,
  DEBT_REDUCTION: true,
  DEBT_WRITE_OFF: true,
  RESTRUCTURE: false,
};

const AUTO_APPLY_NOTE: Readonly<Record<Exclude<ApprovalMode, 'NEEDS_APPROVAL'>, string>> = {
  REQUESTER_IS_APPROVER: 'Talep eden onay yetkilisidir',
  WITHIN_FREE_DAYS: 'Onaysız vade erteleme sınırı içinde',
};

const assertDataAccess = (auth: AuthContext): void => {
  if (auth.role === Role.SYSTEM_ADMIN) throw new ForbiddenError('SYSTEM_ADMIN has no financial/customer data access');
};

const requireRequestableKind = (kind: ChangeRequest['kind']): ChangeRequestKind => {
  if (kind === 'RESTRUCTURE') throw new DomainError('KIND_NOT_SUPPORTED', 'Restructuring requests are not available yet (§42 phase 2)');
  return kind;
};

// Holds the operation right now (role eligible + live grant) — a question,
// not a denial: no security event.
const holdsOperation = async (db: Db, auth: AuthContext, operation: OperationKey, now: Date): Promise<boolean> => {
  const rule = OPERATIONS[operation] as { roles: readonly Role[]; permission?: Prisma.UserPermissionCreateInput['permission'] };
  if (!rule.roles.includes(auth.role)) return false;
  if (!rule.permission) return true;
  const grant = await db.userPermission.findUnique({ where: { userId_permission: { userId: auth.userId, permission: rule.permission } } });
  return grant !== null && (grant.expiresAt === null || grant.expiresAt > now);
};

const approvableKinds = async (db: Db, auth: AuthContext, now: Date): Promise<ChangeRequestKind[]> => {
  const kinds: ChangeRequestKind[] = [];
  for (const kind of ['DUE_DATE_CHANGE', 'DEBT_REDUCTION', 'DEBT_WRITE_OFF'] as const) {
    if (await holdsOperation(db, auth, APPROVE_OPERATION[kind], now)) kinds.push(kind);
  }
  return kinds;
};

// ── Payloads ────────────────────────────────────────────────────────────────

type Payload =
  | { kind: 'DUE_DATE_CHANGE'; changes: DueDateChangeLine[] }
  | { kind: 'DEBT_REDUCTION'; amount: bigint; distribution: ReductionDistribution }
  | { kind: 'DEBT_WRITE_OFF' };

const payloadFromInput = (input: ChangeRequestPreviewInput | CreateChangeRequestInput): Payload => {
  switch (input.kind) {
    case 'DUE_DATE_CHANGE':
      return { kind: 'DUE_DATE_CHANGE', changes: input.payload.changes.map((c) => ({ sourceInstallmentId: c.installmentId, dueDate: c.newDueDate })) };
    case 'DEBT_REDUCTION':
      return { kind: 'DEBT_REDUCTION', amount: input.payload.amountKurus, distribution: input.payload.distribution };
    case 'DEBT_WRITE_OFF':
      return { kind: 'DEBT_WRITE_OFF' };
  }
};

const localFromIso = (s: string): LocalDate => {
  const [year = 0, month = 0, day = 0] = s.split('-').map(Number);
  return { year, month, day };
};

const storedDueDate = z.object({ changes: z.array(z.object({ installmentId: z.string().uuid(), newDueDate: z.string() })) });
const storedReduction = z.object({ amountKurus: z.string().regex(/^\d+$/), distribution: z.enum(['BACKWARD', 'PROPORTIONAL']) });

const payloadFromStored = (kind: ChangeRequestKind, json: Prisma.JsonValue): Payload => {
  switch (kind) {
    case 'DUE_DATE_CHANGE':
      return {
        kind,
        changes: storedDueDate.parse(json).changes.map((c) => ({ sourceInstallmentId: c.installmentId, dueDate: localFromIso(c.newDueDate) })),
      };
    case 'DEBT_REDUCTION': {
      const p = storedReduction.parse(json);
      return { kind, amount: BigInt(p.amountKurus), distribution: p.distribution };
    }
    case 'DEBT_WRITE_OFF':
      return { kind };
  }
};

const payloadToStored = (payload: Payload): StoredChangeRequestPayload => {
  switch (payload.kind) {
    case 'DUE_DATE_CHANGE':
      return { changes: payload.changes.map((c) => ({ installmentId: c.sourceInstallmentId, newDueDate: isoDay(c.dueDate) })) };
    case 'DEBT_REDUCTION':
      return { amountKurus: payload.amount.toString(), distribution: payload.distribution };
    case 'DEBT_WRITE_OFF':
      return {};
  }
};

// ── Proposal: what applying the payload to the current open lines does ────

type Proposal = {
  oldLines: PlanLine[];
  newLines: PlanLine[];
  // What leaves the plan: the reduction / write-off amount (0 for vade).
  removed: bigint;
  maxPostponementDays: number | null;
  withinFreeDays: boolean;
};

type Invalid = { code: string; message: string };

// at: CREATE checks the request as filed; APPROVE re-validates against the
// lines open now (a vade change drops lines paid off since; a reduction
// must still fit the balance; a write-off takes the balance as it is now).
const propose = (payload: Payload, open: readonly PlanLine[], today: LocalDate, freeDays: number, at: 'CREATE' | 'APPROVE'): { ok: true; value: Proposal } | { ok: false; error: Invalid } => {
  switch (payload.kind) {
    case 'DUE_DATE_CHANGE': {
      const r = at === 'CREATE' ? rescheduleLines(open, payload.changes, today) : rebaseDueDateChange(open, payload.changes, today);
      if (!r.ok) return r;
      const lines = Array.isArray(r.value) ? r.value : r.value.lines;
      const c = classifyDueDateChange(open, lines, freeDays);
      return { ok: true, value: { oldLines: [...open], newLines: lines, removed: 0n, maxPostponementDays: c.maxPostponementDays, withinFreeDays: c.withinFreeDays } };
    }
    case 'DEBT_REDUCTION': {
      const r = reduceLines(open, payload.amount, payload.distribution);
      if (!r.ok) return r;
      return { ok: true, value: { oldLines: [...open], newLines: r.value.lines, removed: payload.amount, maxPostponementDays: null, withinFreeDays: false } };
    }
    case 'DEBT_WRITE_OFF': {
      const r = writeOffLines(open);
      if (!r.ok) return r;
      return { ok: true, value: { oldLines: [...open], newLines: r.value.lines, removed: r.value.amount, maxPostponementDays: null, withinFreeDays: false } };
    }
  }
};

const approvalModeFor = async (db: Db, auth: AuthContext, kind: ChangeRequestKind, proposal: Proposal, now: Date): Promise<ApprovalMode> => {
  if (SELF_APPROVAL_ALLOWED[kind] && (await holdsOperation(db, auth, APPROVE_OPERATION[kind], now))) return 'REQUESTER_IS_APPROVER';
  if (kind === 'DUE_DATE_CHANGE' && proposal.withinFreeDays) return 'WITHIN_FREE_DAYS';
  return 'NEEDS_APPROVAL';
};

const snapshotOf = (
  kind: ChangeRequestKind,
  file: ReceivableFile,
  plan: InstallmentPlan,
  proposal: Proposal,
  today: LocalDate,
  freeDays: number,
  approval: ApprovalMode,
): ChangeRequestSnapshot => {
  const totals = changeTotals(proposal.oldLines, proposal.newLines, proposal.removed);
  return {
    kind,
    basePlanId: plan.id,
    basePlanVersion: plan.version,
    currency: file.currency,
    fileStatus: file.status,
    legalFollowUp: isLegalFollowUp(file),
    currentBalance: linesTotal(proposal.oldLines).toString(),
    overdueBalance: overdueTotal(proposal.oldLines, today).toString(),
    oldLines: lineDtos(proposal.oldLines),
    newLines: lineDtos(proposal.newLines),
    oldTotal: totals.oldTotal.toString(),
    newTotal: totals.newTotal.toString(),
    difference: totals.difference.toString(),
    totalsMatch: totals.totalsMatch,
    maxPostponementDays: proposal.maxPostponementDays,
    freeDays: kind === 'DUE_DATE_CHANGE' ? freeDays : null,
    approval,
  };
};

// ── Shared reads ────────────────────────────────────────────────────────────

const assertActive = (file: ReceivableFile): void => {
  // §8: only an ACTIVE file's plan can change. Legal follow-up is not a
  // status and never blocks (§41.14).
  if (file.status !== 'ACTIVE') throw new ConflictError('FILE_NOT_ACTIVE', `Only an ACTIVE file can be changed; this one is ${file.status}`);
};

const requireActivePlan = async (db: Tx, fileId: string): Promise<PlanWithInstallments> => {
  const plan = await readActivePlan(db, fileId);
  if (!plan) throw new DomainError('NO_ACTIVE_PLAN', 'File has no ACTIVE installment plan');
  return plan;
};

const invalidProposal = (error: Invalid): never => {
  throw new BadRequestError(error.code, error.message);
};

// ── Applying an approved change ─────────────────────────────────────────────

// The file's balance per the ledger, by the §5 conventions reconciliation
// check 3 uses — a write-off must close exactly what the books say is owed.
const CREDIT_ENTRY_TYPES = Prisma.sql`'COLLECTION', 'ADVANCE_APPLIED', 'WRITE_OFF', 'DISCOUNT'`;
const ledgerBalanceRow = z.object({ balance: z.custom<Prisma.Decimal | string | number>((v) => v !== null && v !== undefined) });

const fileLedgerBalance = async (tx: Tx, fileId: string): Promise<bigint> => {
  const [row] = z.array(ledgerBalanceRow).parse(
    await tx.$queryRaw`
      SELECT
        COALESCE(SUM(le.debit) FILTER (WHERE le."entryType" = 'DEBT'), 0)
        - (COALESCE(SUM(le.credit) FILTER (WHERE le."entryType" IN (${CREDIT_ENTRY_TYPES})), 0)
           - COALESCE(SUM(le.debit) FILTER (WHERE le."entryType" = 'REVERSAL' AND reversed."entryType" IN (${CREDIT_ENTRY_TYPES})), 0)) AS balance
      FROM "LedgerEntry" le
      LEFT JOIN "LedgerEntry" reversed ON reversed.id = le."reversesId"
      WHERE le."fileId" = ${fileId}::uuid
    `,
  );
  return decimalToMinorUnits(new Prisma.Decimal(String(row?.balance ?? 0)));
};

type Applied = {
  plan: InstallmentPlan;
  adjustmentId: string | null;
  ledgerEntryId: string | null;
  fileStatus: ReceivableFile['status'];
  promisesCancelled: number;
  tasksCancelled: number;
};

const applyProposal = async (
  tx: Tx,
  ctx: { request: ChangeRequest; kind: ChangeRequestKind; file: ReceivableFile; plan: PlanWithInstallments; proposal: Proposal; appliedById: string; now: Date },
): Promise<Applied> => {
  const { request, kind, file, plan, proposal, appliedById, now } = ctx;
  const changeKind = kind === 'DUE_DATE_CHANGE' ? 'DUE_DATE_CHANGE' : kind === 'DEBT_REDUCTION' ? 'DEBT_REDUCTION' : 'DEBT_WRITE_OFF';

  if (kind === 'DEBT_WRITE_OFF') {
    // Installments and ledger disagree: writing off either figure would
    // hide the difference. Reconciliation has to explain it first.
    const ledgerBalance = await fileLedgerBalance(tx, file.id);
    if (ledgerBalance !== proposal.removed) {
      throw new DomainError('LEDGER_MISMATCH', `Installments owe ${proposal.removed} but the ledger says ${ledgerBalance}; reconcile before writing off`);
    }
  }

  const next = await supersedeWithVersion(tx, plan, proposal.newLines, { changeKind, reason: request.reason, changedById: appliedById, changeRequestId: request.id }, now);

  let adjustmentId: string | null = null;
  let ledgerEntryId: string | null = null;
  if (kind !== 'DUE_DATE_CHANGE') {
    // DISCOUNT / WRITE_OFF credit (existing ledger types, §5), sourced from
    // the DebtAdjustment row; the adjustment names the ledger line back.
    adjustmentId = randomUUID();
    const amount = minorUnitsToDecimal(proposal.removed);
    const label = CHANGE_REQUEST_KIND_LABELS[kind];
    const entry = await tx.ledgerEntry.create({
      data: {
        customerId: file.customerId,
        fileId: file.id,
        entryDate: now,
        entryType: kind === 'DEBT_REDUCTION' ? 'DISCOUNT' : 'WRITE_OFF',
        credit: amount,
        currency: file.currency,
        description: `${label} ${file.fileNo}: ${request.reason}`,
        sourceType: 'DebtAdjustment',
        sourceId: adjustmentId,
      },
    });
    ledgerEntryId = entry.id;
    await tx.debtAdjustment.create({
      data: {
        id: adjustmentId,
        fileId: file.id,
        customerId: file.customerId,
        kind: kind === 'DEBT_REDUCTION' ? 'REDUCTION' : 'WRITE_OFF',
        amount,
        currency: file.currency,
        reason: request.reason,
        fromPlanId: plan.id,
        toPlanId: next.id,
        changeRequestId: request.id,
        ledgerEntryId,
        createdById: appliedById,
      },
    });
  }

  let fileStatus: ReceivableFile['status'] = file.status;
  let promisesCancelled = 0;
  let tasksCancelled = 0;
  if (kind === 'DEBT_WRITE_OFF' || proposal.newLines.length === 0) {
    // Write-off → WRITTEN_OFF (§8 ACTIVE → WRITTEN_OFF); a reduction of the
    // whole balance → COMPLETED (nothing is owed). A write-off also cancels
    // the file's pending promises and open tasks, as cancelling a file does.
    const target = kind === 'DEBT_WRITE_OFF' ? 'WRITTEN_OFF' : 'COMPLETED';
    if (kind === 'DEBT_WRITE_OFF') {
      promisesCancelled = (await tx.paymentPromise.updateMany({ where: { fileId: file.id, status: 'PENDING' }, data: { status: 'CANCELLED' } })).count;
      tasksCancelled = (
        await tx.collectionTask.updateMany({ where: { fileId: file.id, status: { in: ['OPEN', 'IN_PROGRESS'] } }, data: { status: 'CANCELLED', closedAt: now } })
      ).count;
    }
    // Compare-and-swap on the status read under the lock.
    const flipped = await tx.receivableFile.updateMany({ where: { id: file.id, status: 'ACTIVE' }, data: { status: target, closedAt: now } });
    if (flipped.count !== 1) throw new ConflictError('PLAN_CHANGED', 'The file changed while the request was being applied; reload and try again');
    fileStatus = target;
  }

  return { plan: next, adjustmentId, ledgerEntryId, fileStatus, promisesCancelled, tasksCancelled };
};

const appliedAudit = (proposal: Proposal, before: PlanWithInstallments, applied: Applied) => ({
  oldValue: {
    planId: before.id,
    version: before.version,
    openBalance: linesTotal(proposal.oldLines).toString(),
    lines: lineDtos(proposal.oldLines),
  },
  newValue: {
    planId: applied.plan.id,
    version: applied.plan.version,
    openBalance: linesTotal(proposal.newLines).toString(),
    lines: lineDtos(proposal.newLines),
    amount: proposal.removed.toString(),
    adjustmentId: applied.adjustmentId,
    ledgerEntryId: applied.ledgerEntryId,
    fileStatus: applied.fileStatus,
    promisesCancelled: applied.promisesCancelled,
    tasksCancelled: applied.tasksCancelled,
  },
});

// ── Notifications (§39) ─────────────────────────────────────────────────────

const APPROVE_PERMISSION = {
  DUE_DATE_CHANGE: 'DUE_DATE_CHANGE_APPROVE',
  DEBT_REDUCTION: 'DEBT_REDUCE_APPROVE',
  DEBT_WRITE_OFF: 'DEBT_WRITE_OFF_APPROVE',
} as const;

// Every active user, other than the requester, who could approve this kind
// for this file right now: role eligible for the approve grant, the grant
// live, and a §13.1 scope that covers the file (a branch manager only for
// their own branch).
const findApprovers = async (db: Db, kind: ChangeRequestKind, file: Pick<ReceivableFile, 'id'>, requesterId: string, now: Date): Promise<Array<{ id: string }>> => {
  const permission = APPROVE_PERMISSION[kind];
  const candidates = await db.user.findMany({
    where: {
      isActive: true,
      id: { not: requesterId },
      role: { in: [...rolesEligibleForPermission(permission)] },
      permissions: { some: { permission, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] } },
    },
    select: { id: true, role: true, branchId: true },
    orderBy: { id: 'asc' },
  });
  const approvers: Array<{ id: string }> = [];
  for (const user of candidates) {
    const scope = fileScopeFilter({ userId: user.id, role: user.role, branchId: user.branchId, sessionId: '' });
    if ((await db.receivableFile.count({ where: { id: file.id, ...scope } })) > 0) approvers.push({ id: user.id });
  }
  return approvers;
};

// "Onay bekleyen işlem: <tür> – <dosya no>" to every approver (findApprovers).
const notifyApprovers = async (
  tx: Tx,
  request: ChangeRequest,
  kind: ChangeRequestKind,
  file: ReceivableFile,
  requesterName: string,
  approvers: ReadonlyArray<{ id: string }>,
): Promise<StaffNotification[]> => {
  const created: StaffNotification[] = [];
  for (const user of approvers) {
    created.push(
      await tx.staffNotification.create({
        data: {
          userId: user.id,
          type: 'CHANGE_REQUEST_PENDING',
          title: `Onay bekleyen işlem: ${CHANGE_REQUEST_KIND_LABELS[kind]} – ${file.fileNo}`,
          body: `${requesterName} tarafından talep edildi.`,
          link: `/restructurings/${request.id}`,
          payload: { requestId: request.id, fileId: file.id, fileNo: file.fileNo, branchId: file.branchId, kind },
          dedupeKey: `change-request-pending-${request.id}-${user.id}`,
        },
      }),
    );
  }
  return created;
};

const pushNotifications = (rows: readonly StaffNotification[]): void => {
  for (const n of rows) emitToUser(n.userId, 'notification:new', toStaffNotificationDto(n));
};

const emitAfterCommit = async (event: DomainEvent, aggregateId: string, trace: TraceContext | undefined): Promise<void> => {
  await prisma.domainEventLog.create({
    data: {
      eventType: event.type,
      aggregateId,
      payload: event.payload as Prisma.InputJsonValue,
      ...(trace?.requestId !== undefined ? { requestId: trace.requestId } : {}),
    },
  });
  events.emit(event);
};

const debtChangedEvent = (file: ReceivableFile, kind: ChangeRequestKind): DomainEvent => ({
  type: 'FileDebtChanged',
  payload: {
    fileId: file.id,
    customerId: file.customerId,
    branchId: file.branchId,
    assignedUserId: file.assignedUserId,
    kind: kind === 'DEBT_WRITE_OFF' ? 'WRITE_OFF' : kind,
  },
});

// ── DTOs ────────────────────────────────────────────────────────────────────

const requestInclude = { file: { select: { fileNo: true } }, branch: { select: { name: true } } } as const;
type RequestRow = Prisma.ChangeRequestGetPayload<{ include: typeof requestInclude }>;

const userNames = async (db: Db, ids: ReadonlyArray<string | null>): Promise<Map<string, string>> => {
  const wanted = [...new Set(ids.filter((id): id is string => id !== null))];
  if (wanted.length === 0) return new Map();
  const users = await db.user.findMany({ where: { id: { in: wanted } }, select: { id: true, fullName: true } });
  return new Map(users.map((u) => [u.id, u.fullName]));
};

const toDto = (row: RequestRow, names: Map<string, string>, auth: AuthContext, approvable: readonly string[]): ChangeRequestDto => ({
  id: row.id,
  fileId: row.fileId,
  fileNo: row.file.fileNo,
  branchId: row.branchId,
  branchName: row.branch.name,
  kind: row.kind,
  status: row.status,
  basePlanId: row.basePlanId,
  payload: storedChangeRequestPayloadSchema.parse(row.payload),
  snapshot: changeRequestSnapshotSchema.parse(row.snapshot),
  reason: row.reason,
  requestedBy: { id: row.requestedById, fullName: names.get(row.requestedById) ?? null },
  requestedAt: row.requestedAt.toISOString(),
  decidedBy: row.decidedById ? { id: row.decidedById, fullName: names.get(row.decidedById) ?? null } : null,
  decidedAt: row.decidedAt?.toISOString() ?? null,
  decisionNote: row.decisionNote,
  resultPlanId: row.resultPlanId,
  canDecide: row.status === 'PENDING' && row.requestedById !== auth.userId && approvable.includes(row.kind),
  canCancel: row.status === 'PENDING' && row.requestedById === auth.userId,
});

const loadDto = async (db: Db, auth: AuthContext, id: string, now: Date): Promise<ChangeRequestDto> => {
  const row = await db.changeRequest.findUniqueOrThrow({ where: { id }, include: requestInclude });
  return toDto(row, await userNames(db, [row.requestedById, row.decidedById]), auth, await approvableKinds(db, auth, now));
};

// ══════════ Preview — POST /files/:id/change-requests/preview (§9) ══════════
// What sending would do, computed exactly as creation does, without writing
// anything. No password.
const previewIn = async (
  db: Tx,
  auth: AuthContext,
  file: ReceivableFile,
  plan: PlanWithInstallments,
  payload: Payload,
  now: Date,
  at: 'CREATE' | 'APPROVE',
): Promise<{ ok: true; proposal: Proposal; preview: ChangeRequestPreviewDto } | { ok: false; error: Invalid }> => {
  const today = istanbulDate(now);
  const freeDays = await readDueDateChangeFreeDays(db);
  const result = propose(payload, openLinesOfPlan(plan), today, freeDays, at);
  if (!result.ok) return result;
  const approval = await approvalModeFor(db, auth, payload.kind, result.value, now);
  return { ok: true, proposal: result.value, preview: { ...snapshotOf(payload.kind, file, plan, result.value, today, freeDays, approval), fileId: file.id, fileNo: file.fileNo } };
};

export const previewChangeRequest = async (auth: AuthContext, fileId: string, input: ChangeRequestPreviewInput, meta: Meta, now: Date): Promise<ChangeRequestPreviewDto> => {
  assertDataAccess(auth);
  await authorizeOperation(auth, REQUEST_OPERATION[input.kind], meta, now);
  return prisma.$transaction(async (tx) => {
    await assertFileInScope(tx, auth, fileId);
    const file = await tx.receivableFile.findUniqueOrThrow({ where: { id: fileId } });
    assertActive(file);
    const plan = await requireActivePlan(tx, fileId);
    if (plan.id !== input.basePlanId) {
      throw new ConflictError('PLAN_CHANGED', 'The plan changed after this was prepared; reload and try again', { currentPlanId: plan.id });
    }
    const r = await previewIn(tx, auth, file, plan, payloadFromInput(input), now, 'CREATE');
    if (!r.ok) return invalidProposal(r.error);
    return r.preview;
  });
};

// ══════════ Approver availability — GET /files/:id/change-requests/approvers ══════════
// For the "İşlemler" menu / dialog (§34): per kind the caller may request,
// whether they hold the approve grant and whether anyone else could
// approve it for this file. Reads only; the create path enforces the same
// rule (409 NO_APPROVER_AVAILABLE).
export const changeRequestApproverAvailability = async (auth: AuthContext, fileId: string, now: Date): Promise<ChangeRequestApproverAvailabilityDto> => {
  assertDataAccess(auth);
  await assertFileInScope(prisma, auth, fileId);
  const kinds: ChangeRequestApproverAvailabilityDto['kinds'] = [];
  for (const kind of ['DUE_DATE_CHANGE', 'DEBT_REDUCTION', 'DEBT_WRITE_OFF'] as const) {
    if (!(await holdsOperation(prisma, auth, REQUEST_OPERATION[kind], now))) continue;
    const requesterIsApprover = SELF_APPROVAL_ALLOWED[kind] && (await holdsOperation(prisma, auth, APPROVE_OPERATION[kind], now));
    const approverAvailable = requesterIsApprover || (await findApprovers(prisma, kind, { id: fileId }, auth.userId, now)).length > 0;
    kinds.push({ kind, requesterIsApprover, approverAvailable });
  }
  return { kinds };
};

// ══════════ Create — POST /files/:id/change-requests ══════════
export const createChangeRequest = async (
  auth: AuthContext,
  fileId: string,
  input: CreateChangeRequestInput,
  trace: TraceContext | undefined,
  meta: Meta,
  now: Date,
): Promise<ChangeRequestDecisionResult> => {
  assertDataAccess(auth);
  await authorizeOperation(auth, REQUEST_OPERATION[input.kind], meta, now);
  const payload = payloadFromInput(input);

  const outcome = await prisma
    .$transaction(
      async (tx) => {
        await lockFileForFinancialMutation(tx, fileId);
        // §13.1 — after the lock, so the scope checked is the scope that commits.
        await assertFileInScope(tx, auth, fileId);
        const file = await tx.receivableFile.findUniqueOrThrow({ where: { id: fileId } });
        assertActive(file);
        if ((await tx.restructureRequest.count({ where: { fileId, status: 'PENDING' } })) > 0) {
          throw new ConflictError('RESTRUCTURE_PENDING', 'A restructuring request for this file is pending; decide it first');
        }
        if ((await tx.changeRequest.count({ where: { fileId, status: 'PENDING' } })) > 0) {
          throw new ConflictError('PENDING_REQUEST_EXISTS', 'This file already has a pending change request; decide or withdraw it first');
        }
        const plan = await requireActivePlan(tx, fileId);
        if (plan.id !== input.basePlanId) {
          throw new ConflictError('PLAN_CHANGED', 'The plan changed after this was prepared; reload and try again', { currentPlanId: plan.id });
        }
        if (input.kind === 'DEBT_WRITE_OFF' && input.confirmFileNo !== file.fileNo) {
          throw new BadRequestError('FILE_NO_MISMATCH', 'The typed file number does not match this file');
        }

        const computed = await previewIn(tx, auth, file, plan, payload, now, 'CREATE');
        if (!computed.ok) return invalidProposal(computed.error);
        const { proposal, preview } = computed;
        const { fileId: _f, fileNo: _n, ...snapshot } = preview;
        // A request that needs approval must have someone to approve it.
        const approvers = snapshot.approval === 'NEEDS_APPROVAL' ? await findApprovers(tx, input.kind, file, auth.userId, now) : [];
        if (snapshot.approval === 'NEEDS_APPROVAL' && approvers.length === 0) {
          throw new ConflictError('NO_APPROVER_AVAILABLE', NO_APPROVER_AVAILABLE_MESSAGE);
        }

        const request = await tx.changeRequest.create({
          data: {
            fileId,
            branchId: file.branchId,
            kind: input.kind,
            basePlanId: plan.id,
            payload: payloadToStored(payload) as Prisma.InputJsonValue,
            snapshot: snapshot as unknown as Prisma.InputJsonValue,
            reason: input.reason,
            requestedById: auth.userId,
            requestedAt: now,
            requestIp: meta.ip,
          },
        });
        await writeAuditLog(tx, trace, {
          userId: auth.userId,
          action: 'change_request.create',
          entityType: 'ChangeRequest',
          entityId: request.id,
          newValue: {
            fileId,
            kind: input.kind,
            payload: payloadToStored(payload),
            approval: snapshot.approval,
            legalFollowUp: snapshot.legalFollowUp,
            currentBalance: snapshot.currentBalance,
            overdueBalance: snapshot.overdueBalance,
            oldTotal: snapshot.oldTotal,
            newTotal: snapshot.newTotal,
            oldLines: snapshot.oldLines,
            newLines: snapshot.newLines,
          },
          ip: meta.ip,
          userAgent: meta.userAgent,
          note: input.reason,
        });

        if (snapshot.approval === 'NEEDS_APPROVAL') {
          const requester = await tx.user.findUnique({ where: { id: auth.userId }, select: { fullName: true } });
          const notifications = await notifyApprovers(tx, request, input.kind, file, requester?.fullName ?? 'Bir kullanıcı', approvers);
          return { requestId: request.id, applied: null, file, notifications };
        }

        // Auto-apply: the requester holds the approve grant, or a vade
        // change within DUE_DATE_CHANGE_FREE_DAYS. Recorded as a decision of
        // its own (decidedById = requester, the reason in decisionNote).
        const applied = await applyProposal(tx, { request, kind: input.kind, file, plan, proposal, appliedById: auth.userId, now });
        const note = snapshot.approval === 'WITHIN_FREE_DAYS' ? `${AUTO_APPLY_NOTE.WITHIN_FREE_DAYS} (${snapshot.freeDays ?? 0} gün)` : AUTO_APPLY_NOTE.REQUESTER_IS_APPROVER;
        await tx.changeRequest.update({
          where: { id: request.id },
          data: { status: 'APPROVED', decidedById: auth.userId, decidedAt: now, decisionNote: note, decisionIp: meta.ip, resultPlanId: applied.plan.id },
        });
        const audit = appliedAudit(proposal, plan, applied);
        await writeAuditLog(tx, trace, {
          userId: auth.userId,
          action: 'change_request.auto_apply',
          entityType: 'ChangeRequest',
          entityId: request.id,
          oldValue: { ...audit.oldValue, status: 'PENDING' },
          newValue: { ...audit.newValue, status: 'APPROVED', fileId, kind: input.kind, approval: snapshot.approval, legalFollowUp: snapshot.legalFollowUp },
          ip: meta.ip,
          userAgent: meta.userAgent,
          note: `${note} — ${input.reason}`,
        });
        return { requestId: request.id, applied, file, notifications: [] as StaffNotification[] };
      },
      { isolationLevel: 'ReadCommitted', timeout: 10_000 },
    )
    .catch((error: unknown) => {
      // Two requests racing past the check: the partial unique index
      // ChangeRequest_one_pending_per_file lets one through.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictError('PENDING_REQUEST_EXISTS', 'This file already has a pending change request; decide or withdraw it first');
      }
      throw error;
    });

  pushNotifications(outcome.notifications);
  if (outcome.applied) await emitAfterCommit(debtChangedEvent(outcome.file, input.kind), fileId, trace);
  return {
    request: await loadDto(prisma, auth, outcome.requestId, now),
    resultPlanId: outcome.applied?.plan.id ?? null,
    fileStatus: outcome.applied?.fileStatus ?? outcome.file.status,
  };
};

// ══════════ Decisions ══════════

// Locks in the posting order (file → plan, then the request row) and
// re-reads the request under the lock.
const lockRequest = async (tx: Tx, requestId: string): Promise<ChangeRequest> => {
  const first = await tx.changeRequest.findUnique({ where: { id: requestId }, select: { fileId: true } });
  if (!first) throw new NotFoundError('Change request not found');
  await lockFileForFinancialMutation(tx, first.fileId);
  await tx.$queryRaw`SELECT id FROM "ChangeRequest" WHERE id = ${requestId}::uuid FOR UPDATE`;
  return tx.changeRequest.findUniqueOrThrow({ where: { id: requestId } });
};

const assertPending = (request: ChangeRequest): void => {
  if (request.status !== 'PENDING') throw new ConflictError('REQUEST_NOT_PENDING', `This request is already ${request.status}`);
};

// The kind of a request, for the route-level authorization of a decision
// (the service authorizes again). Unknown id → null (the service 404s).
export const changeRequestKindOf = async (requestId: string): Promise<ChangeRequestKind | null> => {
  const row = await prisma.changeRequest.findUnique({ where: { id: requestId }, select: { kind: true } });
  return row ? requireRequestableKind(row.kind) : null;
};

const authorizeDecision = async (auth: AuthContext, requestId: string, meta: Meta, now: Date): Promise<ChangeRequestKind> => {
  assertDataAccess(auth);
  const kind = await changeRequestKindOf(requestId);
  if (kind === null) throw new NotFoundError('Change request not found');
  await authorizeOperation(auth, APPROVE_OPERATION[kind], meta, now);
  return kind;
};

// The requester decides nothing about their own request: if they held the
// approve grant it was applied when filed; otherwise this is the four-eyes
// rule. They may withdraw it instead.
const assertNotRequester = (auth: AuthContext, request: ChangeRequest): void => {
  if (request.requestedById === auth.userId) {
    throw new ForbiddenError('You cannot decide your own request; withdraw it instead', 'SELF_APPROVAL_FORBIDDEN');
  }
};

export const REQUEST_STALE_MESSAGE = 'Dosya talepten sonra değişti, yeni talep oluşturun';

// POST /change-requests/:id/approve
export const approveChangeRequest = async (
  auth: AuthContext,
  requestId: string,
  input: ApproveChangeRequestInput,
  trace: TraceContext | undefined,
  meta: Meta,
  now: Date,
): Promise<ChangeRequestDecisionResult> => {
  const kind = await authorizeDecision(auth, requestId, meta, now);

  const outcome = await prisma.$transaction(
    async (tx) => {
      const request = await lockRequest(tx, requestId);
      await assertFileInScope(tx, auth, request.fileId);
      assertPending(request);
      assertNotRequester(auth, request);
      const file = await tx.receivableFile.findUniqueOrThrow({ where: { id: request.fileId } });
      if (kind === 'DEBT_WRITE_OFF' && input.confirmFileNo !== file.fileNo) {
        throw new BadRequestError('FILE_NO_MISMATCH', 'The typed file number does not match this file');
      }

      // Re-validate against the CURRENT state.
      let invalid: Invalid | null = null;
      const plan = await readActivePlan(tx, file.id);
      let proposal: Proposal | null = null;
      if (file.status !== 'ACTIVE') {
        invalid = { code: 'FILE_NOT_ACTIVE', message: `The file is ${file.status} now` };
      } else if (!plan || plan.id !== request.basePlanId) {
        invalid = { code: 'PLAN_CHANGED', message: 'The plan this request was built on has been replaced' };
      } else {
        const r = propose(payloadFromStored(kind, request.payload), openLinesOfPlan(plan), istanbulDate(now), await readDueDateChangeFreeDays(tx), 'APPROVE');
        if (r.ok) proposal = r.value;
        else invalid = r.error;
      }

      if (invalid !== null || proposal === null || plan === null) {
        const why = invalid?.code ?? 'PLAN_CHANGED';
        await tx.changeRequest.update({ where: { id: request.id }, data: { status: 'STALE', decidedAt: now, decisionNote: `${REQUEST_STALE_MESSAGE} (${why})` } });
        await writeAuditLog(tx, trace, {
          userId: auth.userId,
          action: 'change_request.stale',
          entityType: 'ChangeRequest',
          entityId: request.id,
          oldValue: { status: 'PENDING' },
          newValue: { status: 'STALE', fileId: file.id, kind, reasonCode: why, fileStatus: file.status, currentPlanId: plan?.id ?? null, legalFollowUp: isLegalFollowUp(file) },
          ip: meta.ip,
          userAgent: meta.userAgent,
          note: invalid?.message ?? REQUEST_STALE_MESSAGE,
        });
        const notification = await createDecidedNotification(tx, { requestId: request.id, requestedById: request.requestedById, fileId: file.id, fileNo: file.fileNo, kind, status: 'STALE' });
        return { stale: { code: why, message: invalid?.message ?? '' }, notifications: [notification], applied: null, file };
      }

      const snapshot = changeRequestSnapshotSchema.parse(request.snapshot);
      const applied = await applyProposal(tx, { request, kind, file, plan, proposal, appliedById: auth.userId, now });
      await tx.changeRequest.update({
        where: { id: request.id },
        data: {
          status: 'APPROVED',
          decidedById: auth.userId,
          decidedAt: now,
          decisionNote: input.decisionNote ?? null,
          decisionIp: meta.ip,
          resultPlanId: applied.plan.id,
        },
      });
      const audit = appliedAudit(proposal, plan, applied);
      await writeAuditLog(tx, trace, {
        userId: auth.userId,
        action: 'change_request.approve',
        entityType: 'ChangeRequest',
        entityId: request.id,
        oldValue: { ...audit.oldValue, status: 'PENDING' },
        newValue: {
          ...audit.newValue,
          status: 'APPROVED',
          fileId: file.id,
          kind,
          requestedById: request.requestedById,
          // What the requester saw vs what was applied (a collection may
          // have been posted in between).
          requestedAmount: snapshot.difference,
          appliedAmount: proposal.removed.toString(),
          requestedNewTotal: snapshot.newTotal,
          legalFollowUp: isLegalFollowUp(file),
        },
        ip: meta.ip,
        userAgent: meta.userAgent,
        note: input.decisionNote ?? request.reason,
      });
      const notification = await createDecidedNotification(tx, { requestId: request.id, requestedById: request.requestedById, fileId: file.id, fileNo: file.fileNo, kind, status: 'APPROVED' });
      return { stale: null, notifications: [notification], applied, file };
    },
    { isolationLevel: 'ReadCommitted', timeout: 10_000 },
  );

  pushNotifications(outcome.notifications);
  if (outcome.stale) {
    throw new ConflictError('REQUEST_STALE', REQUEST_STALE_MESSAGE, { reason: outcome.stale.code });
  }
  if (outcome.applied) await emitAfterCommit(debtChangedEvent(outcome.file, kind), outcome.file.id, trace);
  return {
    request: await loadDto(prisma, auth, requestId, now),
    resultPlanId: outcome.applied?.plan.id ?? null,
    fileStatus: outcome.applied?.fileStatus ?? outcome.file.status,
  };
};

// POST /change-requests/:id/reject — a note is required; the plan is untouched.
export const rejectChangeRequest = async (
  auth: AuthContext,
  requestId: string,
  input: RejectChangeRequestInput,
  trace: TraceContext | undefined,
  meta: Meta,
  now: Date,
): Promise<ChangeRequestDecisionResult> => {
  const kind = await authorizeDecision(auth, requestId, meta, now);
  const outcome = await prisma.$transaction(async (tx) => {
    const request = await lockRequest(tx, requestId);
    await assertFileInScope(tx, auth, request.fileId);
    assertPending(request);
    assertNotRequester(auth, request);
    const file = await tx.receivableFile.findUniqueOrThrow({ where: { id: request.fileId } });
    await tx.changeRequest.update({
      where: { id: request.id },
      data: { status: 'REJECTED', decidedById: auth.userId, decidedAt: now, decisionNote: input.decisionNote, decisionIp: meta.ip },
    });
    await writeAuditLog(tx, trace, {
      userId: auth.userId,
      action: 'change_request.reject',
      entityType: 'ChangeRequest',
      entityId: request.id,
      oldValue: { status: 'PENDING' },
      newValue: { status: 'REJECTED', fileId: file.id, kind, requestedById: request.requestedById, legalFollowUp: isLegalFollowUp(file) },
      ip: meta.ip,
      userAgent: meta.userAgent,
      note: input.decisionNote,
    });
    const notification = await createDecidedNotification(tx, { requestId: request.id, requestedById: request.requestedById, fileId: file.id, fileNo: file.fileNo, kind, status: 'REJECTED' });
    return { file, notifications: [notification] };
  });
  pushNotifications(outcome.notifications);
  return { request: await loadDto(prisma, auth, requestId, now), resultPlanId: null, fileStatus: outcome.file.status };
};

// POST /change-requests/:id/cancel — only the requester, only while PENDING.
export const cancelChangeRequest = async (auth: AuthContext, requestId: string, trace: TraceContext | undefined, meta: Meta, now: Date): Promise<ChangeRequestDecisionResult> => {
  assertDataAccess(auth);
  const outcome = await prisma.$transaction(async (tx) => {
    const request = await lockRequest(tx, requestId);
    if (request.requestedById !== auth.userId) throw new ForbiddenError('Only the requester can withdraw a request', 'NOT_REQUESTER');
    assertPending(request);
    const file = await tx.receivableFile.findUniqueOrThrow({ where: { id: request.fileId } });
    await tx.changeRequest.update({ where: { id: request.id }, data: { status: 'CANCELLED', decidedById: auth.userId, decidedAt: now, decisionIp: meta.ip } });
    await writeAuditLog(tx, trace, {
      userId: auth.userId,
      action: 'change_request.cancel',
      entityType: 'ChangeRequest',
      entityId: request.id,
      oldValue: { status: 'PENDING' },
      newValue: { status: 'CANCELLED', fileId: file.id, kind: request.kind },
      ip: meta.ip,
      userAgent: meta.userAgent,
      note: 'Talep eden tarafından geri çekildi',
    });
    return { file };
  });
  return { request: await loadDto(prisma, auth, requestId, now), resultPlanId: null, fileStatus: outcome.file.status };
};

// ══════════ Reads ══════════

// GET /change-requests — the caller's §13.1 scope (a branch manager sees
// their branch, an agent their own files). actionable: only what the caller
// may decide now — the "Onay Bekleyenler" inbox.
export const listChangeRequests = async (auth: AuthContext, query: ListChangeRequestsQuery, now: Date): Promise<ChangeRequestListDto> => {
  assertDataAccess(auth);
  const approvable = await approvableKinds(prisma, auth, now);
  const where: Prisma.ChangeRequestWhereInput = {
    AND: [
      { file: fileScopeFilter(auth) },
      ...(query.status !== undefined ? [{ status: query.status }] : []),
      ...(query.kind !== undefined ? [{ kind: query.kind }] : []),
      ...(query.branchId !== undefined ? [{ branchId: query.branchId }] : []),
      ...(query.actionable === true ? [{ status: 'PENDING' as const, kind: { in: approvable }, requestedById: { not: auth.userId } }] : []),
    ],
  };
  const [rows, total] = await Promise.all([
    prisma.changeRequest.findMany({
      where,
      include: requestInclude,
      orderBy: [{ requestedAt: 'desc' }, { id: 'desc' }],
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    }),
    prisma.changeRequest.count({ where }),
  ]);
  const names = await userNames(prisma, rows.flatMap((r) => [r.requestedById, r.decidedById]));
  return { items: rows.map((r) => toDto(r, names, auth, approvable)), total, page: query.page, pageSize: query.pageSize };
};

// The sidebar badge: how many the caller may decide now.
export const countActionableChangeRequests = async (auth: AuthContext, now: Date): Promise<{ count: number }> => {
  assertDataAccess(auth);
  const approvable = await approvableKinds(prisma, auth, now);
  if (approvable.length === 0) return { count: 0 };
  const count = await prisma.changeRequest.count({
    where: { file: fileScopeFilter(auth), status: 'PENDING', kind: { in: approvable }, requestedById: { not: auth.userId } },
  });
  return { count };
};

// GET /files/:id/change-requests — the file history's request list.
export const listFileChangeRequests = async (auth: AuthContext, fileId: string, now: Date): Promise<ChangeRequestDto[]> => {
  assertDataAccess(auth);
  const file = await prisma.receivableFile.findFirst({ where: { id: fileId, ...fileScopeFilter(auth) }, select: { id: true } });
  if (!file) throw new NotFoundError('Receivable file not found');
  const rows = await prisma.changeRequest.findMany({ where: { fileId }, include: requestInclude, orderBy: [{ requestedAt: 'desc' }, { id: 'desc' }] });
  const names = await userNames(prisma, rows.flatMap((r) => [r.requestedById, r.decidedById]));
  const approvable = await approvableKinds(prisma, auth, now);
  return rows.map((r) => toDto(r, names, auth, approvable));
};

// GET /change-requests/:id — with what approving would do NOW (the
// approver compares the snapshot with the current values).
export const getChangeRequest = async (auth: AuthContext, requestId: string, now: Date): Promise<ChangeRequestDetailDto> => {
  assertDataAccess(auth);
  const row = await prisma.changeRequest.findFirst({ where: { id: requestId, file: fileScopeFilter(auth) }, include: requestInclude });
  if (!row) throw new NotFoundError('Change request not found');
  const names = await userNames(prisma, [row.requestedById, row.decidedById]);
  const dto = toDto(row, names, auth, await approvableKinds(prisma, auth, now));
  if (row.status !== 'PENDING' || row.kind === 'RESTRUCTURE') {
    return { ...dto, current: { valid: false, code: 'REQUEST_NOT_PENDING', message: `This request is ${row.status}` } };
  }
  const kind = row.kind;
  const current = await prisma.$transaction(async (tx) => {
    const file = await tx.receivableFile.findUniqueOrThrow({ where: { id: row.fileId } });
    if (file.status !== 'ACTIVE') return { valid: false as const, code: 'FILE_NOT_ACTIVE', message: `The file is ${file.status} now` };
    const plan = await readActivePlan(tx, file.id);
    if (!plan || plan.id !== row.basePlanId) return { valid: false as const, code: 'PLAN_CHANGED', message: 'The plan this request was built on has been replaced' };
    // As the approver would apply it: the approval mode shown is the
    // requester's (the approver is not the one asking).
    const r = await previewIn(tx, auth, file, plan, payloadFromStored(kind, row.payload), now, 'APPROVE');
    if (!r.ok) return { valid: false as const, ...r.error };
    return { valid: true as const, preview: { ...r.preview, approval: dto.snapshot.approval } };
  });
  return { ...dto, current };
};
