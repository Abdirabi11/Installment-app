import { z } from 'zod';

import { paginationSchema } from './common.js';
import { channelSchema } from './promise.js';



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
  
  
  occurredAt: z.coerce.date().optional(),
});
export type CreateInteractionInput = z.infer<typeof createInteractionSchema>;


export const searchInteractionSchema = paginationSchema.extend({
  customerId: z.string().uuid(),
  fileId: z.string().uuid().optional(),
});
export type SearchInteractionInput = z.infer<typeof searchInteractionSchema>;







export const draftInteractionSchema = z.object({
  customerId: z.string().uuid(),
  fileId: z.string().uuid().optional(),
  rawNote: z.string().trim().min(3).max(1000),
});
export type DraftInteractionInput = z.infer<typeof draftInteractionSchema>;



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
