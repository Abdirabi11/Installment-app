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





export const updatePromiseSchema = z.object({
  status: z.literal('CANCELLED'),
  note: z.string().max(1000).optional(),
});
export type UpdatePromiseInput = z.infer<typeof updatePromiseSchema>;

export const promiseStatusSchema = z.enum(['PENDING', 'KEPT', 'PARTIALLY_KEPT', 'BROKEN', 'CANCELLED']);
export type PromiseStatusInput = z.infer<typeof promiseStatusSchema>;





export const searchPromiseSchema = paginationSchema
  .extend({
    customerId: z.string().uuid().optional(),
    fileId: z.string().uuid().optional(),
    status: promiseStatusSchema.optional(),
    ...listFilterFields,
  })
  .refine(dateRangeIsOrdered, DATE_RANGE_ERROR);
export type SearchPromiseInput = z.infer<typeof searchPromiseSchema>;
