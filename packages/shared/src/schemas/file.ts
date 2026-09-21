import { z } from 'zod';

import { currencySchema } from '../money/index.js';
import { paginationSchema } from './common.js';

export const receivableTypeSchema = z.enum(['TREATMENT', 'PRODUCT', 'SERVICE', 'CURRENT_ACCOUNT', 'CONTRACT', 'OTHER']);
export type ReceivableTypeInput = z.infer<typeof receivableTypeSchema>;

export const fileStatusSchema = z.enum(['DRAFT', 'ACTIVE', 'COMPLETED', 'WRITTEN_OFF', 'CANCELLED']);
export type FileStatusInput = z.infer<typeof fileStatusSchema>;

export const legalStatusSchema = z.enum(['NONE', 'CANDIDATE', 'TRANSFERRED', 'IN_PROCEEDINGS', 'RESOLVED']);
export type LegalStatusInput = z.infer<typeof legalStatusSchema>;

// Wire format for every money field in this API: a base-10 string of minor
// units (kuruş) — e.g. "123456" for 1,234.56 TRY. Never a decimal string,
// never a JSON number — both invite float/precision bugs. §4.1.
export const minorUnitsSchema = z
  .string()
  .regex(/^\d+$/, 'must be a non-negative integer string of minor units (kuruş)')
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
});
export type CreateFileInput = z.infer<typeof createFileSchema>;

export const searchFileSchema = paginationSchema.extend({
  q: z.string().min(1).max(255).optional(),
  status: fileStatusSchema.optional(),
  legalStatus: legalStatusSchema.optional(),
  branchId: z.string().uuid().optional(),
  customerId: z.string().uuid().optional(),
});
export type SearchFileInput = z.infer<typeof searchFileSchema>;
