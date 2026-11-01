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

// §23 / §8 promise lifecycle: PENDING -> KEPT | PARTIALLY_KEPT | BROKEN only
// via the system evaluation ("Sistem söz tarihinde tahsilat olup olmadığını
// otomatik kontrol etmelidir"); the only manual status change is İptal.
// PATCH /promises/:id takes one of two bodies:
//   - cancel: { status: 'CANCELLED', note? } (note = İptal nedeni, audited);
//   - edit (client, 2026-11-01): the §23 fields that may change, the
//     updatedAt the client saw (optimistic concurrency) and a required
//     editReason (§36 "Açıklama"). Müşteri never changes; neither does the
//     status.
export const cancelPromiseSchema = z
  .object({
    status: z.literal('CANCELLED'),
    note: z.string().max(1000).optional(),
  })
  .strict();
export type CancelPromiseInput = z.infer<typeof cancelPromiseSchema>;

export const PROMISE_EDIT_REASON_MIN = 5;
export const editPromiseSchema = z
  .object({
    updatedAt: z.string().datetime({ offset: true }),
    editReason: z.string().trim().min(PROMISE_EDIT_REASON_MIN, `editReason must be at least ${PROMISE_EDIT_REASON_MIN} characters`).max(500),
    promisedAt: localDateSchema.optional(),
    amount: minorUnitsSchema.refine((v) => v > 0n, 'amount must be greater than zero').optional(),
    interviewAt: localDateSchema.optional(),
    channel: channelSchema.optional(),
    ownerId: z.string().uuid().optional(),
    // null clears the Açıklama.
    note: z.string().trim().max(1000).nullable().optional(),
  })
  .strict();
export type EditPromiseInput = z.infer<typeof editPromiseSchema>;

export const updatePromiseSchema = z.union([cancelPromiseSchema, editPromiseSchema]);
export type UpdatePromiseInput = z.infer<typeof updatePromiseSchema>;

// GET /promises/:id/history — §36 rows for the promise: who, when, what
// changed (old → new), why.
export type PromiseHistoryEntry = {
  action: 'promise.edit' | 'promise.cancel';
  occurredAt: string;
  user: { id: string | null; fullName: string | null };
  changes: Array<{ field: string; old: string | null; new: string | null }>;
  reason: string | null;
};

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
