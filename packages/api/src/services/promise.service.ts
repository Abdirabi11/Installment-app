import type { CancelPromiseInput, CreatePromiseInput, EditPromiseInput, PromiseHistoryEntry, SearchPromiseInput } from '@alacak-takip/shared';
import { evaluatePromiseOutcome, type LocalDate } from '@alacak-takip/domain';
import { Prisma, Role, type PaymentPromise } from '@prisma/client';
import { z } from 'zod';

import { prisma } from '../db.js';
import { events, type DomainEvent } from '../events/events.js';
import { notificationQueue } from '../jobs/queues.js';
import type { TraceContext } from '../middlewares/traceContext.js';
import { logWithContext } from '../observability/logger.js';
import type { AuthContext } from '../security/authContext.js';
import { BadRequestError, ConflictError, DomainError, ForbiddenError, NotFoundError } from '../security/errors.js';
import { OPERATIONS } from '../security/rbac.js';
import { writeAuditLog } from './audit.service.js';
import { notifyPromiseBroken } from './staffNotification.service.js';
import { authorizeOperation } from './authorization.service.js';
import { customerScopeFilter } from './customer.service.js';
import { fileScopeFilter } from './file.service.js';
import { calendarDayRange, istanbulDate, localDateToJsDate, toLocalDate } from './localDate.util.js';
import { decimalToMinorUnits, minorUnitsToDecimal } from './money.util.js';

const persistAndEmitEvent = async (
  domainEvent: DomainEvent,
  aggregateId: string,
  requestId?: string,
): Promise<void> => {
  await prisma.domainEventLog.create({
    data: {
      eventType: domainEvent.type,
      aggregateId,
      payload: domainEvent.payload as Prisma.InputJsonValue,
      ...(requestId !== undefined ? { requestId } : {}),
    },
  });
  events.emit(domainEvent);
};

const assertPromiseAccess = (auth: AuthContext): void => {
  if (auth.role === Role.SYSTEM_ADMIN) {
    throw new ForbiddenError('SYSTEM_ADMIN has no financial/customer data access');
  }
};

export type PromiseDto = {
  id: string;
  customerId: string;
  fileId: string | null;
  interviewAt: Date;
  promisedAt: Date;
  amount: string;
  currency: string;
  channel: string;
  status: string;
  keptAmount: string;
  evaluatedAt: Date | null;
  note: string | null;
  // Sorumlu Personel (§23) and the optimistic-concurrency token an edit
  // must send back.
  ownerId: string;
  updatedAt: Date;
  // Edited at least once (the "Düzenlendi" badge); history: GET
  // /promises/:id/history.
  edited: boolean;
  // Müşteri (read-only in the edit dialog) and its branch (who may own it).
  customerName: string;
  branchId: string;
};

type CustomerRef = { fullName: string; branchId: string };
const toPromiseDto = (p: PaymentPromise, customer: CustomerRef, edited = false): PromiseDto => ({
  id: p.id,
  customerId: p.customerId,
  fileId: p.fileId,
  interviewAt: p.interviewAt,
  promisedAt: p.promisedAt,
  amount: decimalToMinorUnits(p.amount).toString(),
  currency: p.currency,
  channel: p.channel,
  status: p.status,
  keptAmount: decimalToMinorUnits(p.keptAmount).toString(),
  evaluatedAt: p.evaluatedAt,
  note: p.note,
  ownerId: p.ownerId,
  updatedAt: p.updatedAt,
  edited,
  customerName: customer.fullName,
  branchId: customer.branchId,
});

// Which of these promises have a promise.edit audit row — one query.
const editedIds = async (ids: readonly string[]): Promise<Set<string>> => {
  if (ids.length === 0) return new Set();
  const rows = await prisma.auditLog.findMany({
    where: { action: 'promise.edit', entityType: 'PaymentPromise', entityId: { in: [...ids] } },
    select: { entityId: true },
    distinct: ['entityId'],
  });
  return new Set(rows.map((r) => r.entityId));
};

const promiseEvent = (
  type: 'PromiseUpdated' | 'PromiseCancelled',
  p: PaymentPromise,
  branchId: string,
): DomainEvent => ({ type, payload: { promiseId: p.id, customerId: p.customerId, branchId, fileId: p.fileId } });

// §13.2 "Add interaction / promise" tier (ADD_INTERACTION) — the creator
// becomes the promise's owner (follow-up responsibility), since the schema
// has no separate concept of who's assigned to chase it.
export const createPromise = async (
  auth: AuthContext,
  input: CreatePromiseInput,
  trace: TraceContext | undefined,
  meta: { ip: string | null; userAgent: string | null },
): Promise<PromiseDto> => {
  assertPromiseAccess(auth);
  // ADD_INTERACTION, as at the route (not Muhasebe, which only reads promises).
  await authorizeOperation(auth, 'ADD_INTERACTION', meta);

  const customer = await prisma.customer.findFirst({
    where: { id: input.customerId, ...customerScopeFilter(auth) },
  });
  if (!customer) {
    throw new NotFoundError('Customer not found');
  }

  if (input.fileId !== undefined) {
    const file = await prisma.receivableFile.findFirst({ where: { id: input.fileId, ...fileScopeFilter(auth) } });
    if (!file || file.customerId !== input.customerId) {
      throw new NotFoundError('Receivable file not found for this customer');
    }
  }

  const promise = await prisma.paymentPromise.create({
    data: {
      customerId: input.customerId,
      ...(input.fileId !== undefined ? { fileId: input.fileId } : {}),
      interviewAt: localDateToJsDate(input.interviewAt),
      promisedAt: localDateToJsDate(input.promisedAt),
      amount: minorUnitsToDecimal(input.amount),
      currency: input.currency,
      channel: input.channel,
      ownerId: auth.userId,
      ...(input.note !== undefined ? { note: input.note } : {}),
    },
  });

  await persistAndEmitEvent(
    {
      type: 'PromiseGiven',
      payload: {
        promiseId: promise.id,
        customerId: promise.customerId,
        branchId: customer.branchId,
        fileId: promise.fileId,
        promisedAt: promise.promisedAt.toISOString(),
        amount: input.amount.toString(),
      },
    },
    promise.id,
    trace?.requestId,
  );

  return toPromiseDto(promise, customer);
};

export type PromiseSearchResult = { items: PromiseDto[]; total: number; page: number; pageSize: number };

// Viewing tier, not ADD_INTERACTION — a promise is customer/file-scoped
// data to look at, not a follow-up action. Scope is enforced the same way
// createPromise/cancelPromise resolve it, via the Customer relation rather
// than a denormalized branchId on PaymentPromise itself.
export const searchPromises = async (auth: AuthContext, query: SearchPromiseInput): Promise<PromiseSearchResult> => {
  assertPromiseAccess(auth);

  const promised = calendarDayRange(query);
  const where: Prisma.PaymentPromiseWhereInput = {
    // The branch filter narrows inside the caller's customer scope (§13.1).
    customer: { AND: [customerScopeFilter(auth), ...(query.branchId ? [{ branchId: query.branchId }] : [])] },
    ...(promised ? { promisedAt: promised } : {}),
    ...(query.customerId ? { customerId: query.customerId } : {}),
    ...(query.fileId ? { fileId: query.fileId } : {}),
    ...(query.status ? { status: query.status } : {}),
  };

  const [items, total] = await prisma.$transaction([
    prisma.paymentPromise.findMany({
      where,
      include: { customer: { select: { fullName: true, branchId: true } } },
      orderBy: { promisedAt: 'desc' },
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    }),
    prisma.paymentPromise.count({ where }),
  ]);

  const edited = await editedIds(items.map((i) => i.id));
  return { items: items.map((i) => toPromiseDto(i, i.customer, edited.has(i.id))), total, page: query.page, pageSize: query.pageSize };
};

// The promise, if the caller's customer scope (§13.1) covers it — otherwise
// "not found", as for any read.
const findScopedPromise = async (db: Prisma.TransactionClient | typeof prisma, auth: AuthContext, promiseId: string) => {
  const promise = await db.paymentPromise.findFirst({ where: { id: promiseId, customer: customerScopeFilter(auth) }, include: { customer: { select: { branchId: true, fullName: true } } } });
  if (!promise) throw new NotFoundError('Payment promise not found');
  return promise;
};

const isoDay = (d: Date): string => d.toISOString().slice(0, 10);

// §23 / §8: PENDING -> KEPT | PARTIALLY_KEPT | BROKEN only via the system
// evaluation. The only manual status change is PENDING -> CANCELLED. The
// reason (note) is recorded in a promise.cancel audit row (§36), with the
// Açıklama it replaces as the old value.
export const cancelPromise = async (
  auth: AuthContext,
  promiseId: string,
  input: CancelPromiseInput,
  trace: TraceContext | undefined,
  meta: { ip: string | null; userAgent: string | null },
  now: Date,
): Promise<PromiseDto> => {
  assertPromiseAccess(auth);
  await authorizeOperation(auth, 'ADD_INTERACTION', meta, now);

  const { updated, branchId, customer } = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "PaymentPromise" WHERE id = ${promiseId}::uuid FOR UPDATE`;
    const promise = await findScopedPromise(tx, auth, promiseId);
    if (promise.status !== 'PENDING') {
      throw new DomainError('PROMISE_NOT_PENDING', `Cannot cancel a promise with status ${promise.status}`);
    }
    const row = await tx.paymentPromise.update({
      where: { id: promiseId },
      data: { status: 'CANCELLED', evaluatedAt: now, ...(input.note !== undefined ? { note: input.note } : {}) },
    });
    await writeAuditLog(tx, trace, {
      userId: auth.userId,
      action: 'promise.cancel',
      entityType: 'PaymentPromise',
      entityId: promiseId,
      oldValue: { status: 'PENDING', ...(input.note !== undefined && input.note !== promise.note ? { note: promise.note } : {}) },
      newValue: {
        status: 'CANCELLED',
        ...(input.note !== undefined && input.note !== promise.note ? { note: input.note } : {}),
        customerId: promise.customerId,
        fileId: promise.fileId,
      },
      ip: meta.ip,
      userAgent: meta.userAgent,
      ...(input.note !== undefined ? { note: input.note } : {}),
    });
    return { updated: row, branchId: promise.customer.branchId, customer: promise.customer };
  });

  await persistAndEmitEvent(promiseEvent('PromiseCancelled', updated, branchId), promiseId, trace?.requestId);
  return toPromiseDto(updated, customer, (await editedIds([promiseId])).has(promiseId));
};

// ══════════ Ödeme sözü düzenleme — §23, §34, §36, §39 (client 2026-11-01) ══════════
// PATCH /promises/:id with the edit body. The §23 fields that may change:
// Söz Tarihi, Söz Verilen Tutar, Görüşme Tarihi, Görüşme Kanalı, Sorumlu
// Personel, Açıklama. Müşteri and the status never change here — KEPT /
// PARTIALLY_KEPT / BROKEN are the system's alone (§23 "Sistem söz tarihinde
// tahsilat olup olmadığını otomatik kontrol etmelidir"), so an edit can
// never create, remove or count a broken promise (§4, §28).
//
// Who (§34 "Tahsilat Personeli: Ödeme sözü alma"): every role that may
// take a promise (ADD_INTERACTION), within its customer scope (§13.1). No
// password: operational, not a debt change.
//
// Rules: only a PENDING promise whose evaluation is not due yet (its date
// is today or later) — a settled or overdue one is 409 PROMISE_NOT_EDITABLE;
// optimistic concurrency on updatedAt (409 PROMISE_CHANGED), checked under
// a row lock; new Söz Tarihi ≥ today and Görüşme Tarihi ≤ today (İstanbul);
// Görüşme Tarihi never later than it was, so every payment the evaluation
// window already covered still counts toward keptAmount; amount ≤ the
// file's open balance; the owner an active user who may take promises and
// sees this customer. One promise.edit audit row (§36) with ONLY the
// changed fields (old → new) and the reason.
const OWNER_ROLES = OPERATIONS.ADD_INTERACTION.roles as readonly Role[];

const fileOpenBalance = async (tx: Prisma.TransactionClient, fileId: string): Promise<bigint> => {
  const file = await tx.receivableFile.findUnique({ where: { id: fileId }, select: { status: true } });
  if (!file || file.status !== 'ACTIVE') return 0n;
  const agg = await tx.installment.aggregate({
    where: { plan: { fileId, status: 'ACTIVE' }, status: { not: 'CANCELLED' } },
    _sum: { amount: true, paidAmount: true },
  });
  return decimalToMinorUnits(agg._sum.amount ?? new Prisma.Decimal(0)) - decimalToMinorUnits(agg._sum.paidAmount ?? new Prisma.Decimal(0));
};

const compareDay = (a: LocalDate, b: LocalDate): number => a.year - b.year || a.month - b.month || a.day - b.day;
const dayOf = (d: LocalDate): string => `${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`;

export const NOT_EDITABLE_MESSAGE = 'Sonuçlanmış söz düzenlenemez, yeni söz oluşturun';

export const editPromise = async (
  auth: AuthContext,
  promiseId: string,
  input: EditPromiseInput,
  trace: TraceContext | undefined,
  meta: { ip: string | null; userAgent: string | null },
  now: Date,
): Promise<PromiseDto> => {
  assertPromiseAccess(auth);
  await authorizeOperation(auth, 'ADD_INTERACTION', meta, now);
  const today = istanbulDate(now);

  const { updated, branchId, customer, oldDay } = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "PaymentPromise" WHERE id = ${promiseId}::uuid FOR UPDATE`;
    const promise = await findScopedPromise(tx, auth, promiseId);

    // A settled promise, or one whose evaluation is due (date passed, the
    // system has not judged it yet), is not edited — a new promise is taken.
    if (promise.status !== 'PENDING' || promise.evaluatedAt !== null || compareDay(toLocalDate(promise.promisedAt), today) < 0) {
      throw new ConflictError('PROMISE_NOT_EDITABLE', NOT_EDITABLE_MESSAGE);
    }
    if (promise.updatedAt.getTime() !== new Date(input.updatedAt).getTime()) {
      throw new ConflictError('PROMISE_CHANGED', 'The promise changed after it was loaded; reload and try again', { updatedAt: promise.updatedAt.toISOString() });
    }

    const changesOld: Record<string, string | null> = {};
    const changesNew: Record<string, string | null> = {};
    const data: Prisma.PaymentPromiseUpdateInput = {};

    if (input.promisedAt !== undefined && dayOf(input.promisedAt) !== isoDay(promise.promisedAt)) {
      if (compareDay(input.promisedAt, today) < 0) throw new BadRequestError('PROMISE_DATE_IN_PAST', 'Söz Tarihi bugünden önce olamaz');
      changesOld['promisedAt'] = isoDay(promise.promisedAt);
      changesNew['promisedAt'] = dayOf(input.promisedAt);
      data.promisedAt = localDateToJsDate(input.promisedAt);
    }
    if (input.interviewAt !== undefined && dayOf(input.interviewAt) !== isoDay(promise.interviewAt)) {
      if (compareDay(input.interviewAt, today) > 0) throw new BadRequestError('INTERVIEW_DATE_IN_FUTURE', 'Görüşme Tarihi bugünden sonra olamaz');
      if (compareDay(input.interviewAt, toLocalDate(promise.interviewAt)) > 0) {
        throw new BadRequestError('INTERVIEW_DATE_MOVED_LATER', 'Görüşme Tarihi ileri alınamaz: o tarihten beri alınan tahsilatlar söze sayılmaya devam etmeli');
      }
      changesOld['interviewAt'] = isoDay(promise.interviewAt);
      changesNew['interviewAt'] = dayOf(input.interviewAt);
      data.interviewAt = localDateToJsDate(input.interviewAt);
    }
    if (input.amount !== undefined && input.amount !== decimalToMinorUnits(promise.amount)) {
      if (promise.fileId !== null) {
        const open = await fileOpenBalance(tx, promise.fileId);
        if (input.amount > open) throw new BadRequestError('PROMISE_AMOUNT_EXCEEDS_BALANCE', `Söz Verilen Tutar dosyanın kalan borcundan (${open}) büyük olamaz`);
      }
      changesOld['amount'] = decimalToMinorUnits(promise.amount).toString();
      changesNew['amount'] = input.amount.toString();
      data.amount = minorUnitsToDecimal(input.amount);
    }
    if (input.channel !== undefined && input.channel !== promise.channel) {
      changesOld['channel'] = promise.channel;
      changesNew['channel'] = input.channel;
      data.channel = input.channel;
    }
    if (input.ownerId !== undefined && input.ownerId !== promise.ownerId) {
      const owner = await tx.user.findUnique({ where: { id: input.ownerId }, select: { id: true, role: true, branchId: true, isActive: true } });
      const eligible =
        owner !== null &&
        owner.isActive &&
        OWNER_ROLES.includes(owner.role) &&
        (await tx.customer.count({ where: { id: promise.customerId, ...customerScopeFilter({ userId: owner.id, role: owner.role, branchId: owner.branchId, sessionId: '' }) } })) > 0;
      if (!eligible) throw new BadRequestError('OWNER_NOT_ELIGIBLE', 'Sorumlu Personel bu müşteriye erişimi olan aktif bir kullanıcı olmalıdır');
      changesOld['ownerId'] = promise.ownerId;
      changesNew['ownerId'] = input.ownerId;
      data.ownerId = input.ownerId;
    }
    if (input.note !== undefined && (input.note || null) !== promise.note) {
      changesOld['note'] = promise.note;
      changesNew['note'] = input.note || null;
      data.note = input.note || null;
    }
    if (Object.keys(changesNew).length === 0) throw new BadRequestError('NOTHING_TO_CHANGE', 'Hiçbir alan değişmiyor');

    const row = await tx.paymentPromise.update({ where: { id: promiseId }, data });
    await writeAuditLog(tx, trace, {
      userId: auth.userId,
      action: 'promise.edit',
      entityType: 'PaymentPromise',
      entityId: promiseId,
      oldValue: changesOld,
      newValue: { ...changesNew, customerId: promise.customerId, fileId: promise.fileId },
      ip: meta.ip,
      userAgent: meta.userAgent,
      note: input.editReason,
    });
    return { updated: row, branchId: promise.customer.branchId, customer: promise.customer, oldDay: changesOld['promisedAt'] ?? null };
  });

  // §39: a reminder queued for the old day must not go out. Its job id is
  // its dedupe key; a job already running is stopped by its own re-check
  // (loadContext compares the day). The new day's reminder is enqueued by
  // the hourly dispatch on that day.
  if (oldDay !== null) {
    try {
      await notificationQueue.remove(`promise-${promiseId}-${oldDay}`);
    } catch (err) {
      logWithContext('warn', 'could not remove a queued promise reminder; it will drop itself', { promiseId, error: err instanceof Error ? err.message : String(err) });
    }
  }
  await persistAndEmitEvent(promiseEvent('PromiseUpdated', updated, branchId), promiseId, trace?.requestId);
  return toPromiseDto(updated, customer, true);
};

// GET /promises/:id/history — "Kim, ne zaman, ne değişti (eski → yeni),
// neden" (§36), from the immutable audit rows.
const auditRecord = z.record(z.unknown()).nullable();
export const getPromiseHistory = async (auth: AuthContext, promiseId: string): Promise<PromiseHistoryEntry[]> => {
  assertPromiseAccess(auth);
  await findScopedPromise(prisma, auth, promiseId);
  const rows = await prisma.auditLog.findMany({
    where: { entityType: 'PaymentPromise', entityId: promiseId, action: { in: ['promise.edit', 'promise.cancel'] } },
    orderBy: { id: 'desc' },
  });
  const users = await prisma.user.findMany({ where: { id: { in: rows.map((r) => r.userId).filter((id): id is string => id !== null) } }, select: { id: true, fullName: true } });
  const asText = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
  return rows.map((r) => {
    const oldValue = auditRecord.parse(r.oldValue ?? null) ?? {};
    const newValue = auditRecord.parse(r.newValue ?? null) ?? {};
    const fields = [...new Set([...Object.keys(oldValue), ...Object.keys(newValue)])].filter((f) => f !== 'customerId' && f !== 'fileId');
    return {
      action: r.action as PromiseHistoryEntry['action'],
      occurredAt: r.occurredAt.toISOString(),
      user: { id: r.userId, fullName: users.find((u) => u.id === r.userId)?.fullName ?? null },
      changes: fields.map((field) => ({ field, old: asText(oldValue[field]), new: asText(newValue[field]) })),
      reason: r.note,
    };
  });
};

export type EvaluatePromisesResult = { kept: number; partiallyKept: number; broken: number };

// Who asks for an evaluation — it decides which promises are judged:
//   SWEEP      — the nightly promise-evaluator (00:20 İstanbul). Judges
//                every PENDING promise whose Söz Tarihi has ENDED
//                (promisedAt < today): §23 "Sistem söz tarihinde tahsilat
//                olup olmadığını otomatik kontrol etmelidir" — the customer
//                has the whole promised day to pay.
//   COLLECTION — the re-check after a new collection (promiseQueue
//                `reevaluate`, one customer). Judges the ended ones the same
//                way, and may settle one due TODAY early, but only as KEPT
//                (the full amount has arrived); short of that it stays
//                PENDING until the day has ended — never BROKEN or
//                PARTIALLY_KEPT on the promised day itself.
export type EvaluationTrigger = 'SWEEP' | 'COLLECTION';

// §12.2 promise-evaluator / §23. The pure decision (KEPT vs.
// PARTIALLY_KEPT vs. BROKEN) lives in packages/domain — this function's job
// is only to gather what was actually collected and apply it. Once a
// promise leaves PENDING it is excluded, so rerunning is a no-op —
// idempotent by construction. customerId narrows to one customer.
export const evaluatePromises = async (
  today: LocalDate,
  now: Date,
  options: { trigger: EvaluationTrigger; customerId?: string | undefined },
): Promise<EvaluatePromisesResult> => {
  const todayDate = new Date(Date.UTC(today.year, today.month - 1, today.day));
  const sameDayEarlyKept = options.trigger === 'COLLECTION';

  const duePromises = await prisma.paymentPromise.findMany({
    where: {
      status: 'PENDING',
      promisedAt: sameDayEarlyKept ? { lte: todayDate } : { lt: todayDate },
      ...(options.customerId !== undefined ? { customerId: options.customerId } : {}),
    },
  });

  let kept = 0;
  let partiallyKept = 0;
  let broken = 0;

  for (const promise of duePromises) {
    // Collections posted for this customer between the interview and the
    // promised date (inclusive), excluding cancelled ones — a cancelled
    // collection was never really kept toward the promise.
    const collections = await prisma.collection.findMany({
      where: {
        customerId: promise.customerId,
        currency: promise.currency,
        cancelledAt: null,
        paidAt: { gte: promise.interviewAt, lte: promise.promisedAt },
      },
    });
    const collectedAmount = collections.reduce((sum, c) => sum + decimalToMinorUnits(c.amount), 0n);
    const promisedAmount = decimalToMinorUnits(promise.amount);

    const outcome = evaluatePromiseOutcome(promisedAmount, collectedAmount);
    // The promised day has not ended: only an early success settles it.
    const dayEnded = promise.promisedAt.getTime() < todayDate.getTime();
    if (!dayEnded && outcome !== 'KEPT') continue;

    // Compare-and-swap on what was read: a promise edited meanwhile (new
    // Söz Tarihi, §23) or settled by another run is left alone — it is
    // judged on its new date by a later run, never on the old one.
    const settled = await prisma.paymentPromise.updateMany({
      where: { id: promise.id, status: 'PENDING', promisedAt: promise.promisedAt, updatedAt: promise.updatedAt },
      data: { status: outcome, keptAmount: minorUnitsToDecimal(collectedAmount), evaluatedAt: now },
    });
    if (settled.count !== 1) continue;

    if (outcome === 'KEPT') {
      kept += 1;
    } else if (outcome === 'PARTIALLY_KEPT') {
      partiallyKept += 1;
    } else {
      broken += 1;
      // §39 "Ödeme sözü tutulmadı" — to the promise's owner.
      await notifyPromiseBroken(promise);
      await persistAndEmitEvent(
        { type: 'PromiseBroken', payload: { promiseId: promise.id, customerId: promise.customerId } },
        promise.id,
      );
    }
  }

  return { kept, partiallyKept, broken };
};
