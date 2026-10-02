import { z } from 'zod';

import { DATE_RANGE_ERROR, dateRangeIsOrdered, listFilterFields, paginationSchema } from './common.js';

export const customerTypeSchema = z.enum(['INDIVIDUAL', 'COMPANY']);
export type CustomerTypeInput = z.infer<typeof customerTypeSchema>;

export const riskLevelSchema = z.enum(['LOW', 'MEDIUM', 'HIGH', 'VERY_HIGH']);
export type RiskLevelInput = z.infer<typeof riskLevelSchema>;

// Format checks only (11-digit TCKN, 10/11-digit VKN) — the official TCKN
// checksum algorithm is a Sprint 2 follow-up, not implemented here.
const nationalIdSchema = z.string().regex(/^\d{11}$/, 'nationalId must be 11 digits');
const passportNoSchema = z.string().regex(/^[A-Za-z0-9]{3,20}$/, 'passportNo must be 3-20 alphanumeric characters');
const taxNoSchema = z.string().regex(/^\d{10,11}$/, 'taxNo must be 10 or 11 digits');

const customerBaseSchema = z.object({
  customerNo: z.string().min(1).max(50),
  type: customerTypeSchema,
  fullName: z.string().min(1).max(255),
  nationalId: nationalIdSchema.optional(),
  passportNo: passportNoSchema.optional(),
  taxNo: taxNoSchema.optional(),
  phone: z.string().min(5).max(20),
  phoneAlt: z.string().min(5).max(20).optional(),
  email: z.string().email().optional(),
  address: z.string().max(1000).optional(),
  branchId: z.string().uuid(),
  assignedUserId: z.string().uuid().optional(),
  notes: z.string().max(2000).optional(),
  // §17 / KVKK — messaging preferences. Consent is explicit opt-in; when
  // omitted on create it stays false.
  preferredLanguage: z.enum(['TR', 'EN']).optional(),
  communicationConsent: z.boolean().optional(),
  channelPreference: z.enum(['SMS', 'EMAIL']).optional(),
});

export const createCustomerSchema = customerBaseSchema;
export type CreateCustomerInput = z.infer<typeof createCustomerSchema>;

// customerNo is the immutable public identifier — not patchable here.
export const updateCustomerSchema = customerBaseSchema.omit({ customerNo: true }).partial();
export type UpdateCustomerInput = z.infer<typeof updateCustomerSchema>;

// GET /customers — name/phone/customer-no, branch, risk. Strict: an
// identity number in a URL would land in access logs, browser history and
// proxies (KVKK), so any other key is refused rather than ignored.
// dateFrom/dateTo: the day the customer was registered (createdAt).
export const searchCustomerQuerySchema = paginationSchema
  .extend({
    q: z.string().min(1).max(255).optional(),
    riskLevel: riskLevelSchema.optional(),
    ...listFilterFields,
  })
  .strict()
  .refine(dateRangeIsOrdered, DATE_RANGE_ERROR);

// POST /customers/search — the same, plus exact lookups by T.C. Kimlik No,
// passport or tax number, which travel only in the request body.
export const searchCustomerSchema = paginationSchema
  .extend({
    q: z.string().min(1).max(255).optional(),
    nationalId: nationalIdSchema.optional(),
    passportNo: passportNoSchema.optional(),
    taxNo: taxNoSchema.optional(),
    riskLevel: riskLevelSchema.optional(),
    ...listFilterFields,
  })
  .refine(dateRangeIsOrdered, DATE_RANGE_ERROR);
export type SearchCustomerInput = z.infer<typeof searchCustomerSchema>;
