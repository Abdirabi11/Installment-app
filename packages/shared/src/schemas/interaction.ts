import { z } from 'zod';

import { paginationSchema } from './common.js';
import { channelSchema } from './promise.js';

// §21/§22 — a logged contact attempt with a customer (call, SMS, visit …)
// and what came of it. Mirrors the Prisma InteractionOutcome enum.
export const interactionOutcomeSchema = z.enum([
  'UNREACHABLE',
  'WILL_PAY',
  'PAID_TO_VERIFY',
  'PROMISE_GIVEN',
  'WILL_PAY_PARTIAL',
  'DISPUTES',
  'REQUESTS_RESTRUCTURE',
  'LEGAL_MATTER',
  'WRONG_RECORD',
  'OTHER',
]);
export type InteractionOutcomeInput = z.infer<typeof interactionOutcomeSchema>;

export const createInteractionSchema = z.object({
  customerId: z.string().uuid(),
  fileId: z.string().uuid().optional(),
  taskId: z.string().uuid().optional(),
  channel: channelSchema,
  outcome: interactionOutcomeSchema,
  note: z.string().trim().max(2000).optional(),
  // When the contact happened, if not just now (logged after the fact).
  // Never in the future — checked again server-side against its own clock.
  occurredAt: z.coerce.date().optional(),
});
export type CreateInteractionInput = z.infer<typeof createInteractionSchema>;

// Listing is per customer (the customer card's history); optionally one file.
export const searchInteractionSchema = paginationSchema.extend({
  customerId: z.string().uuid(),
  fileId: z.string().uuid().optional(),
});
export type SearchInteractionInput = z.infer<typeof searchInteractionSchema>;

// ══════════ Görüşme Asistanı — AI-assisted interaction drafts ══════════
// The agent types (or dictates) one free-text line after a call; the API
// proposes the structured form. Nothing is persisted by the draft endpoint:
// the agent reviews the proposal and submits it through the normal
// POST /interactions, /promises and /tasks endpoints, with their own
// validation, RBAC and audit. The model is an input method, never a writer.
export const draftInteractionSchema = z.object({
  customerId: z.string().uuid(),
  fileId: z.string().uuid().optional(),
  rawNote: z.string().trim().min(3).max(1000),
});
export type DraftInteractionInput = z.infer<typeof draftInteractionSchema>;

// Why part of a proposal was dropped or needs a second look. The UI shows
// these next to the affected field; they never block the agent.
export const interactionDraftWarningSchema = z.enum([
  'PROMISE_DATE_MISSING',
  'PROMISE_DATE_INVALID',
  'PROMISE_DATE_IN_PAST',
  'PROMISE_DATE_TOO_FAR',
  'PROMISE_AMOUNT_MISSING',
  'PROMISE_AMOUNT_INVALID',
  'PROMISE_EXCEEDS_BALANCE',
  'TASK_DATE_INVALID',
  'TASK_DATE_IN_PAST',
  'NOTE_REDACTED',
]);
export type InteractionDraftWarning = z.infer<typeof interactionDraftWarningSchema>;
