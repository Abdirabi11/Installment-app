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
