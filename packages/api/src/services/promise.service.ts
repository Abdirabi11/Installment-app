import type { CreatePromiseInput, SearchPromiseInput, UpdatePromiseInput } from '@alacak-takip/shared';
import { evaluatePromiseOutcome, type LocalDate } from '@alacak-takip/domain';
import { Prisma, Role, type PaymentPromise } from '@prisma/client';

import { prisma } from '../db.js';
import { events, type DomainEvent } from '../events/events.js';
import type { TraceContext } from '../middlewares/traceContext.js';
import type { AuthContext } from '../security/authContext.js';
import { DomainError, ForbiddenError, NotFoundError } from '../security/errors.js';
import { customerScopeFilter } from './customer.service.js';
import { fileScopeFilter } from './file.service.js';
import { calendarDayRange, localDateToJsDate } from './localDate.util.js';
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
};

const toPromiseDto = (p: PaymentPromise): PromiseDto => ({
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
});

// §13.2 "Add interaction / promise" tier (ADD_INTERACTION) — the creator
// becomes the promise's owner (follow-up responsibility), since the schema
// has no separate concept of who's assigned to chase it.
export const createPromise = async (
  auth: AuthContext,
  input: CreatePromiseInput,
  trace: TraceContext | undefined,
): Promise<PromiseDto> => {
  assertPromiseAccess(auth);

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
        promisedAt: promise.promisedAt.toISOString(),
        amount: input.amount.toString(),
      },
    },
    promise.id,
    trace?.requestId,
  );

  return toPromiseDto(promise);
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
      orderBy: { promisedAt: 'desc' },
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    }),
    prisma.paymentPromise.count({ where }),
  ]);

  return { items: items.map(toPromiseDto), total, page: query.page, pageSize: query.pageSize };
};

// §8: PENDING -> KEPT | PARTIALLY_KEPT | BROKEN only via the nightly
// evaluator. The only manual transition is PENDING -> CANCELLED — enforced
// here since a promise that's already been evaluated (or already cancelled)
// has nothing left for a human to change.
export const cancelPromise = async (
  auth: AuthContext,
  promiseId: string,
  input: UpdatePromiseInput,
  now: Date,
): Promise<PromiseDto> => {
  assertPromiseAccess(auth);

  const promise = await prisma.paymentPromise.findUnique({ where: { id: promiseId } });
  if (!promise) {
    throw new NotFoundError('Payment promise not found');
  }

  const customer = await prisma.customer.findFirst({
    where: { id: promise.customerId, ...customerScopeFilter(auth) },
  });
  if (!customer) {
    throw new NotFoundError('Payment promise not found');
  }

  if (promise.status !== 'PENDING') {
    throw new DomainError('PROMISE_NOT_PENDING', `Cannot cancel a promise with status ${promise.status}`);
  }

  const updated = await prisma.paymentPromise.update({
    where: { id: promiseId },
    data: {
      status: input.status,
      evaluatedAt: now,
      ...(input.note !== undefined ? { note: input.note } : {}),
    },
  });

  return toPromiseDto(updated);
};

export type EvaluatePromisesResult = { kept: number; partiallyKept: number; broken: number };

// §12.2 promise-evaluator (00:20) / §23. The pure decision (KEPT vs.
// PARTIALLY_KEPT vs. BROKEN) lives in packages/domain — this function's job
// is only to gather what was actually collected and apply it.
//
// Only PENDING promises whose promisedAt has arrived are eligible — a
// promise for a future date hasn't had its chance to be kept yet. Once a
// promise leaves PENDING it's excluded from the query, so rerunning this job
// against the same day is a no-op for anything already evaluated —
// idempotent by construction, no separate dedup key needed.
//
// customerId narrows to one customer — used by the CollectionPosted fan-out
// (promiseQueue's `reevaluate` job) so a fresh payment can settle that
// customer's promise immediately rather than waiting for the nightly sweep.
// Omitted, it evaluates every due promise system-wide (the nightly job).
export const evaluatePromises = async (
  today: LocalDate,
  now: Date,
  customerId?: string,
): Promise<EvaluatePromisesResult> => {
  const todayDate = new Date(Date.UTC(today.year, today.month - 1, today.day));

  const duePromises = await prisma.paymentPromise.findMany({
    where: {
      status: 'PENDING',
      promisedAt: { lte: todayDate },
      ...(customerId !== undefined ? { customerId } : {}),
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

    await prisma.paymentPromise.update({
      where: { id: promise.id },
      data: { status: outcome, keptAmount: minorUnitsToDecimal(collectedAmount), evaluatedAt: now },
    });

    if (outcome === 'KEPT') {
      kept += 1;
    } else if (outcome === 'PARTIALLY_KEPT') {
      partiallyKept += 1;
    } else {
      broken += 1;
      await persistAndEmitEvent(
        { type: 'PromiseBroken', payload: { promiseId: promise.id, customerId: promise.customerId } },
        promise.id,
      );
    }
  }

  return { kept, partiallyKept, broken };
};
