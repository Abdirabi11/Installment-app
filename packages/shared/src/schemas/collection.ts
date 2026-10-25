import { z } from 'zod';

import { DATE_RANGE_ERROR, dateRangeIsOrdered, listFilterFields, paginationSchema, queryBooleanSchema } from './common.js';
import { minorUnitsSchema } from './file.js';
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
  
  
  
  targetedAcknowledged: z.boolean().optional(),
  
  
  backdateReason: z.string().max(1000).optional(),
});
export type PostCollectionInput = z.infer<typeof postCollectionSchema>;




export const correctCollectionSchema = postCollectionSchema.extend({
  reason: z.string().min(1).max(1000),
});
export type CorrectCollectionInput = z.infer<typeof correctCollectionSchema>;

export const idempotencyKeyHeaderSchema = z.object({
  'idempotency-key': z.string().min(1).max(255),
});
export type IdempotencyKeyHeaderInput = z.infer<typeof idempotencyKeyHeaderSchema>;





export const searchCollectionSchema = paginationSchema
  .extend({
    staffId: z.string().uuid().optional(),
    fileId: z.string().uuid().optional(),
    customerId: z.string().uuid().optional(),
    cancelled: queryBooleanSchema.optional(),
    ...listFilterFields,
  })
  .refine(dateRangeIsOrdered, DATE_RANGE_ERROR);
export type SearchCollectionInput = z.infer<typeof searchCollectionSchema>;
