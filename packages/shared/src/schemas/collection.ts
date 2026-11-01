import { z } from 'zod';

import { DATE_RANGE_ERROR, dateRangeIsOrdered, listFilterFields, paginationSchema, queryBooleanSchema } from './common.js';
import { minorUnitsSchema, receivableTypeSchema } from './file.js';
import { localDateSchema, paymentMethodSchema } from './plan.js';

export const allocationModeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('AUTO') }),
  z.object({ kind: z.literal('TARGETED'), installmentId: z.string().uuid() }),
  z.object({
    kind: z.literal('MANUAL'),
    splits: z.array(z.object({ installmentId: z.string().uuid(), amount: minorUnitsSchema })).min(1),
  }),
]);
export type AllocationModeInput = z.infer<typeof allocationModeSchema>;

// Remainder disposition — INV-7: posting cannot proceed without one when
// the allocation leaves money over.
export const remainderDispositionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('ADVANCE') }),
  z.object({ kind: z.literal('REFUND') }),
  z.object({ kind: z.literal('OFFSET'), targetFileId: z.string().uuid() }),
]);
export type RemainderDispositionInput = z.infer<typeof remainderDispositionSchema>;

export const postCollectionSchema = z.object({
  amount: minorUnitsSchema,
  paidAt: localDateSchema,
  method: paymentMethodSchema,
  accountId: z.string().uuid().optional(),
  description: z.string().max(1000).optional(),
  mode: allocationModeSchema,
  remainderDisposition: remainderDispositionSchema.optional(),
  // Acknowledgement of WARN_OLDER_OVERDUE_EXISTS for a TARGETED posting —
  // the UI must show the warning and require this before resubmitting.
  // Stored on the audit log entry so the choice stays auditable.
  targetedAcknowledged: z.boolean().optional(),
  // Required (by the service) when paidAt is further back than the
  // backdating window — only supervisors may do that, and it is audited.
  backdateReason: z.string().max(1000).optional(),
});
export type PostCollectionInput = z.infer<typeof postCollectionSchema>;

// Correction (§17): cancel the original, post a new one linked by
// replacesId. Same shape as posting a fresh collection, plus the reason the
// original is being corrected.
export const correctCollectionSchema = postCollectionSchema.extend({
  reason: z.string().min(1).max(1000),
});
export type CorrectCollectionInput = z.infer<typeof correctCollectionSchema>;

export const idempotencyKeyHeaderSchema = z.object({
  'idempotency-key': z.string().min(1).max(255),
});
export type IdempotencyKeyHeaderInput = z.infer<typeof idempotencyKeyHeaderSchema>;

// Viewing tier — same as View file/statement (§13.2). There was no way to
// list collections at all before this; only posting/cancelling/correcting
// one by id existed.
// dateFrom/dateTo: the payment date (paidAt). staffId: who posted it.
export const searchCollectionSchema = paginationSchema
  .extend({
    staffId: z.string().uuid().optional(),
    fileId: z.string().uuid().optional(),
    customerId: z.string().uuid().optional(),
    cancelled: queryBooleanSchema.optional(),
    // Alacak Türü of the collection's file (dashboard drill-down, §4).
    type: receivableTypeSchema.optional(),
    ...listFilterFields,
  })
  .refine(dateRangeIsOrdered, DATE_RANGE_ERROR);
export type SearchCollectionInput = z.infer<typeof searchCollectionSchema>;
