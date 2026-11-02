import { createHash } from 'node:crypto';

import {
  formatLiraAmount,
  normalizeInteractionDraft,
  redactForLlm,
  type InteractionDraft,
  type LocalDate,
} from '@alacak-takip/domain';
import type { DraftInteractionInput, InteractionDraftWarning } from '@alacak-takip/shared';
import { Role } from '@prisma/client';

import type { ExtractionContext, InteractionExtractor } from '../ai/interactionExtractor.js';
import { prisma } from '../db.js';
import { logWithContext } from '../observability/logger.js';
import type { AuthContext } from '../security/authContext.js';
import { ForbiddenError, NotFoundError, ServiceUnavailableError } from '../security/errors.js';
import { isRoleEligible } from './authorization.service.js';
import { customerScopeFilter } from './customer.service.js';
import { fileScopeFilter } from './file.service.js';
import { istanbulDate, istanbulDbDate, localDateToJsDate, toLocalDate } from './localDate.util.js';
import { decimalToMinorUnits } from './money.util.js';

// ══════════ Görüşme Asistanı — AI-assisted interaction drafts ══════════
// Proposes, never persists. The response pre-fills the agent's form; saving
// goes through POST /interactions, /promises and /tasks like a hand-typed
// entry, so validation, RBAC, idempotency and audit are exactly theirs.
// Because nothing is written, this endpoint needs no idempotency key or
// row lock: a retried draft is just another proposal.

export type InteractionDraftDto = {
  outcome: string;
  channel: string | null;
  summary: string;
  // amount: kuruş as a string, like every other money field in the API.
  // Dates: LocalDate objects, the shape POST /promises and /tasks accept.
  promise: { promisedAt: LocalDate | null; amount: string | null; currency: string | null } | null;
  suggestedTask: { type: string; dueDate: LocalDate | null; priority: string } | null;
  warnings: InteractionDraftWarning[];
  ai: { model: string; promptVersion: string };
};

const WEEKDAYS_TR = ['Pazar', 'Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi'] as const;
const DAY_MS = 86_400_000;

const isoOf = (d: LocalDate): string =>
  `${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`;

type FileFigures = NonNullable<ExtractionContext['file']> & { outstandingMinor: bigint };

// Open, overdue and next-due figures of the file's ACTIVE plan, in bigint
// kuruş. Only the plan in force counts: superseded/cancelled plans' rows
// are history.
const fileFigures = async (fileId: string, currency: string, today: LocalDate): Promise<FileFigures> => {
  const todayDb = localDateToJsDate(today);
  const rows = await prisma.installment.findMany({
    where: { plan: { fileId, status: 'ACTIVE' }, status: { not: 'CANCELLED' } },
    select: { dueDate: true, carriedDueDate: true, amount: true, paidAmount: true },
    orderBy: [{ dueDate: 'asc' }, { seq: 'asc' }],
  });
  let outstanding = 0n;
  let overdue = 0n;
  let oldestOverdue: Date | null = null;
  let next: { dueDate: Date; amount: bigint } | null = null;
  for (const r of rows) {
    const remaining = decimalToMinorUnits(r.amount) - decimalToMinorUnits(r.paidAmount);
    if (remaining <= 0n) continue;
    outstanding += remaining;
    // §8.1: a carried remainder is owed on the date it moved to.
    const owedOn = r.carriedDueDate ?? r.dueDate;
    if (owedOn.getTime() < todayDb.getTime()) {
      overdue += remaining;
      if (oldestOverdue === null || owedOn < oldestOverdue) oldestOverdue = owedOn;
    } else if (next === null || owedOn < next.dueDate) {
      next = { dueDate: owedOn, amount: remaining };
    } else if (owedOn.getTime() === next.dueDate.getTime()) {
      next = { dueDate: owedOn, amount: next.amount + remaining };
    }
  }
  return {
    currency,
    outstandingMinor: outstanding,
    outstanding: formatLiraAmount(outstanding),
    overdue: formatLiraAmount(overdue),
    oldestOverdueDays: oldestOverdue ? Math.round((todayDb.getTime() - oldestOverdue.getTime()) / DAY_MS) : null,
    nextInstallment: next ? { dueDate: isoOf(toLocalDate(next.dueDate)), amount: formatLiraAmount(next.amount) } : null,
  };
};

const toDto = (d: InteractionDraft, currency: string | null, ai: InteractionDraftDto['ai']): InteractionDraftDto => ({
  outcome: d.outcome,
  channel: d.channel,
  summary: d.summary,
  promise: d.promise
    ? { promisedAt: d.promise.promisedAt, amount: d.promise.amount?.toString() ?? null, currency }
    : null,
  suggestedTask: d.suggestedTask,
  warnings: [...d.warnings],
  ai,
});

export const draftInteraction = async (
  auth: AuthContext,
  input: DraftInteractionInput,
  now: Date,
  extractor: InteractionExtractor | null,
  maxPromiseDays: number,
): Promise<InteractionDraftDto> => {
  // Same tier as logging the interaction (ADD_INTERACTION), as at the route.
  if (!isRoleEligible(auth, 'ADD_INTERACTION')) {
    throw new ForbiddenError('RBAC denied (ADD_INTERACTION): ROLE_NOT_ELIGIBLE', 'ROLE_NOT_ELIGIBLE');
  }
  if (auth.role === Role.SYSTEM_ADMIN) {
    throw new ForbiddenError('SYSTEM_ADMIN has no financial/customer data access');
  }
  if (extractor === null) {
    throw new ServiceUnavailableError('AI_ASSIST_DISABLED', 'AI assistance is not enabled on this installation');
  }

  // Scope first: nothing about an out-of-scope customer reaches the model.
  const customer = await prisma.customer.findFirst({ where: { id: input.customerId, ...customerScopeFilter(auth) }, select: { id: true } });
  if (!customer) {
    throw new NotFoundError('Customer not found');
  }
  const file =
    input.fileId === undefined
      ? null
      : await prisma.receivableFile.findFirst({ where: { id: input.fileId, ...fileScopeFilter(auth) }, select: { customerId: true, currency: true } });
  if (input.fileId !== undefined && (!file || file.customerId !== input.customerId)) {
    throw new NotFoundError('Receivable file not found for this customer');
  }

  const today = istanbulDate(now);
  const figures = file && input.fileId !== undefined ? await fileFigures(input.fileId, file.currency, today) : null;
  const pending = await prisma.paymentPromise.findFirst({
    where: {
      customerId: input.customerId,
      status: 'PENDING',
      promisedAt: { gte: istanbulDbDate(now) },
      ...(input.fileId !== undefined ? { fileId: input.fileId } : {}),
    },
    orderBy: { promisedAt: 'asc' },
    select: { promisedAt: true, amount: true, currency: true },
  });

  const context: ExtractionContext = {
    todayIso: isoOf(today),
    todayWeekday: WEEKDAYS_TR[localDateToJsDate(today).getUTCDay()] ?? '',
    file: figures
      ? {
          currency: figures.currency,
          outstanding: figures.outstanding,
          overdue: figures.overdue,
          oldestOverdueDays: figures.oldestOverdueDays,
          nextInstallment: figures.nextInstallment,
        }
      : null,
    pendingPromise: pending
      ? { date: isoOf(toLocalDate(pending.promisedAt)), amount: formatLiraAmount(decimalToMinorUnits(pending.amount)), currency: pending.currency }
      : null,
  };

  const redaction = redactForLlm(input.rawNote);
  const { draft: raw, meta } = await extractor(redaction.text, context);
  const draft = normalizeInteractionDraft(raw, {
    today,
    maxPromiseDays,
    outstanding: figures?.outstandingMinor ?? null,
    noteRedacted: redaction.redacted,
  });

  // The record of what the model was asked and proposed — minus the note
  // itself, which is personal data and stays out of the logs; its hash
  // lets a disputed draft be matched to the saved interaction.
  logWithContext('info', 'ai draft produced', {
    userId: auth.userId,
    customerId: input.customerId,
    fileId: input.fileId ?? null,
    noteSha256: createHash('sha256').update(input.rawNote).digest('hex'),
    model: meta.model,
    promptVersion: meta.promptVersion,
    inputTokens: meta.inputTokens,
    outputTokens: meta.outputTokens,
    latencyMs: meta.latencyMs,
    outcome: draft.outcome,
    warnings: draft.warnings,
  });

  return toDto(draft, file?.currency ?? null, { model: meta.model, promptVersion: meta.promptVersion });
};
