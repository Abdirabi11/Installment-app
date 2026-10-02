import { z } from 'zod';

import { currencySchema } from '../money/index.js';
import { DATE_RANGE_ERROR, dateRangeIsOrdered, listFilterFields, paginationSchema } from './common.js';
import { minorUnitsSchema } from './file.js';
import { localDateSchema } from './plan.js';

export const channelSchema = z.enum(['PHONE', 'WHATSAPP', 'SMS', 'EMAIL', 'IN_PERSON', 'OTHER']);
export type ChannelInput = z.infer<typeof channelSchema>;

export const createPromiseSchema = z.object({
  customerId: z.string().uuid(),
  fileId: z.string().uuid().optional(),
  interviewAt: localDateSchema,
  promisedAt: localDateSchema,
  amount: minorUnitsSchema,
  currency: currencySchema,
  channel: channelSchema,
  note: z.string().max(1000).optional(),
});
export type CreatePromiseInput = z.infer<typeof createPromiseSchema>;

// §8's promise lifecycle: PENDING -> KEPT | PARTIALLY_KEPT | BROKEN happens
// only via the nightly evaluator (promise.service.ts's evaluatePromises).
// The only manual transition is PENDING -> CANCELLED, so that's the only
// thing this endpoint accepts — it is not a general-purpose promise editor.
export const updatePromiseSchema = z.object({
  status: z.literal('CANCELLED'),
  note: z.string().max(1000).optional(),
});
export type UpdatePromiseInput = z.infer<typeof updatePromiseSchema>;

export const promiseStatusSchema = z.enum(['PENDING', 'KEPT', 'PARTIALLY_KEPT', 'BROKEN', 'CANCELLED']);
export type PromiseStatusInput = z.infer<typeof promiseStatusSchema>;

// Listing tier is the same as View file/statement (§13.2's viewing rows) —
// a promise is customer/file-scoped data, not a follow-up action, so it
// doesn't need ADD_INTERACTION.
// dateFrom/dateTo: the promised payment date (promisedAt).
export const searchPromiseSchema = paginationSchema
  .extend({
    customerId: z.string().uuid().optional(),
    fileId: z.string().uuid().optional(),
    status: promiseStatusSchema.optional(),
    ...listFilterFields,
  })
  .refine(dateRangeIsOrdered, DATE_RANGE_ERROR);
export type SearchPromiseInput = z.infer<typeof searchPromiseSchema>;
