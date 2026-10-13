import { z } from 'zod';

import { currencySchema } from '../money/index.js';
import { DATE_RANGE_ERROR, dateRangeIsOrdered, isoDaySchema, listFilterFields, paginationSchema } from './common.js';
import { EXECUTIVE_OVERDUE_BUCKETS } from './executive.js';

// Alacak Türü — the client's two kinds of receivable (2026-10), nothing
// else: every file is a treatment or an orthodontic treatment.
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

// Wire format for every money field in this API: a base-10 string of minor
// units (kuruş) — e.g. "123456" for 1,234.56 TRY. Never a decimal string,
// never a JSON number — both invite float/precision bugs. §4.1.
// At most 18 digits: every money column is DECIMAL(18,2), whose largest
// value is 10^18 − 1 kuruş. Anything longer used to reach Postgres and fail
// there as a 500; now it is a clean validation error.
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
  // A receivable file is money still owed: a 0 ₺ file, or one paid in full
  // up front, would sit ACTIVE with zero-value installments and inflate
  // every file count on the dashboards.
  .refine((f) => f.totalAmount > 0n, { message: 'totalAmount must be greater than zero', path: ['totalAmount'] })
  .refine((f) => (f.downPayment ?? 0n) < f.totalAmount, { message: 'downPayment must be less than totalAmount', path: ['downPayment'] });
export type CreateFileInput = z.infer<typeof createFileSchema>;

// Payment health of an active file, as the dashboard draws it: OVERDUE =
// at least one installment overdue (or partly paid and overdue) on its
// active plan; ON_TIME = none. Derived from installments — not a file status.
export const fileHealthSchema = z.enum(['ON_TIME', 'OVERDUE']);
export type FileHealthInput = z.infer<typeof fileHealthSchema>;

// dateFrom/dateTo: the day the file was opened (openedAt).
// agingBucket: files with an overdue installment in that bucket (domain
// DEFAULT_AGING_BUCKETS, as on the dashboard); implies health=OVERDUE.
// staffId: the assigned agent.
// type: the file's Alacak Türü (the dashboard's Tedavi / Ortodonti split).
// dueDateFrom/dueDateTo: ACTIVE files whose ACTIVE plan still has money owed
// (amount > paidAmount, not CANCELLED) on an installment whose effective due
// date (§8.1, COALESCE(carriedDueDate, dueDate)) falls in these whole days —
// the dashboard's month-outlook definition, so its "Bu Ay Geciken" and
// "Gelecek Ay Beklenen" bars open exactly the files they sum.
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

// POST /files/:id/cancel — a file opened by mistake. DRAFT: always (nothing
// is booked yet). ACTIVE: FILE_CLOSE permission and no live collections
// (§8 fileTransitions); its DEBT line is reversed, never deleted.
export const cancelFileSchema = z.object({
  reason: z.string().trim().min(10, 'reason must be at least 10 characters').max(1000),
});
export type CancelFileInput = z.infer<typeof cancelFileSchema>;
