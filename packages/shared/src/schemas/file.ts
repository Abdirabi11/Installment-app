import { z } from 'zod';

import { currencySchema } from '../money/index.js';
import { DATE_RANGE_ERROR, dateRangeIsOrdered, isoDaySchema, listFilterFields, paginationSchema } from './common.js';
import { EXECUTIVE_OVERDUE_BUCKETS } from './executive.js';



export const receivableTypeSchema = z.enum(['TEDAVI', 'ORTODONTI']);
export type ReceivableTypeInput = z.infer<typeof receivableTypeSchema>;

export const RECEIVABLE_TYPE_LABELS: Readonly<Record<ReceivableTypeInput, string>> = {
  TEDAVI: 'Tedavi',
  ORTODONTI: 'Ortodonti',
};

export const fileStatusSchema = z.enum(['DRAFT', 'ACTIVE', 'COMPLETED', 'WRITTEN_OFF', 'CANCELLED']);
export type FileStatusInput = z.infer<typeof fileStatusSchema>;

export const legalStatusSchema = z.enum(['NONE', 'CANDIDATE', 'TRANSFERRED', 'IN_PROCEEDINGS', 'RESOLVED']);
export type LegalStatusInput = z.infer<typeof legalStatusSchema>;







export const minorUnitsSchema = z
  .string()
  .regex(/^\d{1,18}$/, 'must be a non-negative integer string of minor units (kuruş), at most 18 digits')
  .transform((v) => BigInt(v));
export type MinorUnitsInput = z.infer<typeof minorUnitsSchema>;

export const createFileSchema = z.object({
  customerId: z.string().uuid(),
  branchId: z.string().uuid(),
  assignedUserId: z.string().uuid().optional(),
  type: receivableTypeSchema,
  description: z.string().max(1000).optional(),
  currency: currencySchema,
  totalAmount: minorUnitsSchema,
  downPayment: minorUnitsSchema.optional(),
})
  
  
  
  .refine((f) => f.totalAmount > 0n, { message: 'totalAmount must be greater than zero', path: ['totalAmount'] })
  .refine((f) => (f.downPayment ?? 0n) < f.totalAmount, { message: 'downPayment must be less than totalAmount', path: ['downPayment'] });
export type CreateFileInput = z.infer<typeof createFileSchema>;




export const fileHealthSchema = z.enum(['ON_TIME', 'OVERDUE']);
export type FileHealthInput = z.infer<typeof fileHealthSchema>;











export const searchFileSchema = paginationSchema
  .extend({
    q: z.string().min(1).max(255).optional(),
    status: fileStatusSchema.optional(),
    legalStatus: legalStatusSchema.optional(),
    customerId: z.string().uuid().optional(),
    health: fileHealthSchema.optional(),
    agingBucket: z.enum(EXECUTIVE_OVERDUE_BUCKETS).optional(),
    staffId: z.string().uuid().optional(),
    type: receivableTypeSchema.optional(),
    dueDateFrom: isoDaySchema.optional(),
    dueDateTo: isoDaySchema.optional(),
    ...listFilterFields,
  })
  .refine(dateRangeIsOrdered, DATE_RANGE_ERROR)
  .refine((q) => !q.dueDateFrom || !q.dueDateTo || q.dueDateFrom <= q.dueDateTo, {
    message: 'dueDateFrom must not be after dueDateTo',
    path: ['dueDateFrom'],
  })
  .refine((q) => !(q.agingBucket && q.health === 'ON_TIME'), {
    message: 'agingBucket selects overdue files; it cannot be combined with health=ON_TIME',
    path: ['agingBucket'],
  });
export type SearchFileInput = z.infer<typeof searchFileSchema>;




export const cancelFileSchema = z.object({
  reason: z.string().trim().min(10, 'reason must be at least 10 characters').max(1000),
});
export type CancelFileInput = z.infer<typeof cancelFileSchema>;
