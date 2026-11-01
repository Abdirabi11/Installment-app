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

// The primary phone is globally unique (client, 2026-10, §13.1): two
// spellings of one number — "0532 123 45 67", "+90 532 123 45 67",
// "5321234567" — must be recognisable as the same number, so only digits,
// spaces, ( ) - . and one leading + are accepted, with 10–15 digits. The
// comparison itself uses domain phoneKey / SQL customer_phone_key.
const PHONE_FORMAT_MESSAGE = 'Geçerli bir telefon numarası girin (10–15 rakam; yalnızca rakam, boşluk, ( ) - . ve başta +)';
const phoneSchema = z
  .string({ required_error: 'Telefon numarası zorunludur' })
  .trim()
  .min(5, 'Telefon numarası zorunludur')
  .max(20)
  .refine((v) => {
    const digits = v.replace(/\D/g, '').length;
    return /^\+?[\d\s().-]+$/.test(v) && digits >= 10 && digits <= 15;
  }, PHONE_FORMAT_MESSAGE);

const customerBaseSchema = z.object({
  customerNo: z.string().min(1).max(50),
  type: customerTypeSchema,
  fullName: z.string({ required_error: 'Ad Soyad / Unvan zorunludur' }).trim().min(1, 'Ad Soyad / Unvan zorunludur').max(255),
  nationalId: nationalIdSchema.optional(),
  passportNo: passportNoSchema.optional(),
  taxNo: taxNoSchema.optional(),
  phone: phoneSchema,
  phoneAlt: z.string().min(5).max(20).optional(),
  email: z.string().email().optional(),
  address: z.string({ required_error: 'Adres zorunludur' }).trim().min(1, 'Adres zorunludur').max(1000),
  branchId: z.string().uuid(),
  assignedUserId: z.string().uuid().optional(),
  notes: z.string().max(2000).optional(),
  // §17 / KVKK — messaging preferences. Consent is explicit opt-in; when
  // omitted on create it stays false.
  preferredLanguage: z.enum(['TR', 'EN']).optional(),
  communicationConsent: z.boolean().optional(),
  channelPreference: z.enum(['SMS', 'EMAIL']).optional(),
});

// Required customer record (client, 2026-10): every customer has a name
// (fullName — refused blank or whitespace-only on create and on update by
// its field rule; the column is NOT NULL, so no stored record lacks one),
// a phone number and an address; a person (INDIVIDUAL) has a T.C. Kimlik No, a
// company a Vergi No. A passport number is optional extra information.
// One rule for both sides: createCustomerSchema applies it to the request,
// customer.service applies it to the record an update would leave behind
// (an update is a PATCH, and older records may predate the rule).
export type CustomerRequiredField = 'fullName' | 'phone' | 'address' | 'nationalId' | 'taxNo';

export type CustomerRequiredFieldsState = {
  type: CustomerTypeInput;
  fullName: string | null | undefined;
  phone: string | null | undefined;
  address: string | null | undefined;
  hasNationalId: boolean;
  hasTaxNo: boolean;
};

export const CUSTOMER_REQUIRED_FIELD_MESSAGES: Readonly<Record<CustomerRequiredField, string>> = {
  fullName: 'Ad Soyad / Unvan zorunludur',
  phone: 'Telefon numarası zorunludur',
  address: 'Adres zorunludur',
  nationalId: 'Bireysel müşteri için TCKN zorunludur',
  taxNo: 'Kurumsal müşteri için Vergi No zorunludur',
};

const isBlank = (v: string | null | undefined): boolean => v === null || v === undefined || v.trim() === '';

export const missingCustomerFields = (c: CustomerRequiredFieldsState): CustomerRequiredField[] => {
  const missing: CustomerRequiredField[] = [];
  if (isBlank(c.fullName)) missing.push('fullName');
  if (isBlank(c.phone)) missing.push('phone');
  if (isBlank(c.address)) missing.push('address');
  if (c.type === 'INDIVIDUAL' && !c.hasNationalId) missing.push('nationalId');
  if (c.type === 'COMPANY' && !c.hasTaxNo) missing.push('taxNo');
  return missing;
};

export const createCustomerSchema = customerBaseSchema.superRefine((c, ctx) => {
  // fullName, phone and address already fail on their own field rules when blank.
  const missing = missingCustomerFields({
    type: c.type,
    fullName: c.fullName,
    phone: c.phone,
    address: c.address,
    hasNationalId: c.nationalId !== undefined,
    hasTaxNo: c.taxNo !== undefined,
  }).filter((f) => f === 'nationalId' || f === 'taxNo');
  for (const field of missing) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: [field], message: CUSTOMER_REQUIRED_FIELD_MESSAGES[field] });
  }
});
export type CreateCustomerInput = z.infer<typeof createCustomerSchema>;

// customerNo is the immutable public identifier — not patchable here. A
// field given must be valid (a blank phone or address is refused); whether
// the resulting record is complete is checked by the service against the
// stored values (missingCustomerFields).
export const updateCustomerSchema = customerBaseSchema.omit({ customerNo: true }).partial();
export type UpdateCustomerInput = z.infer<typeof updateCustomerSchema>;

// GET /customers — name/phone/customer-no, branch, risk. Strict: an
// identity number in a URL would land in access logs, browser history and
// proxies (KVKK), so any other key is refused rather than ignored.
// dateFrom/dateTo: the day the customer was registered (createdAt).
// §30 "Her satır tıklanabilir olmalı ve ilgili müşteri listesine
// açılmalıdır": the customers with an ACTIVE file in that row — an
// installment in the aging bucket, or (NOT_DUE) still owed and not late.
export const customerAgingBucketSchema = z.enum(['NOT_DUE', 'EARLY', 'FOLLOW_UP', 'SERIOUS', 'CRITICAL', 'LEGAL_CANDIDATE']);

// q (§38 genel arama): Ad Soyad, Telefon, Hasta No (customer number), and
// Dosya No / Alacak No (the number of any of their files — the receivable
// file is the "alacak"). T.C. and Pasaport go in the POST body.
export const searchCustomerQuerySchema = paginationSchema
  .extend({
    q: z.string().min(1).max(255).optional(),
    riskLevel: riskLevelSchema.optional(),
    agingBucket: customerAgingBucketSchema.optional(),
    type: z.enum(['TEDAVI', 'ORTODONTI']).optional(),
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
    agingBucket: customerAgingBucketSchema.optional(),
    type: z.enum(['TEDAVI', 'ORTODONTI']).optional(),
    ...listFilterFields,
  })
  .refine(dateRangeIsOrdered, DATE_RANGE_ERROR);
export type SearchCustomerInput = z.infer<typeof searchCustomerSchema>;

// ══════════ Shared customer profile: branch access (§13.1) ══════════
// A customer has one home branch (Customer.branchId). ACCOUNTING or
// GENERAL_MANAGER may grant another branch access to the same profile, so
// that branch can open its own receivable file instead of registering a
// duplicate. assignedUserId is the person at the granted branch who works
// the customer there (an agent sees a shared customer only through it).
export const customerBranchAccessParamSchema = z.object({
  id: z.string().uuid(),
  accessId: z.string().uuid(),
});
export type CustomerBranchAccessParamInput = z.infer<typeof customerBranchAccessParamSchema>;

const accessReasonSchema = z.string().trim().min(3, 'Gerekçe en az 3 karakter olmalıdır').max(500);

export const grantCustomerBranchAccessSchema = z
  .object({
    branchId: z.string().uuid(),
    assignedUserId: z.string().uuid().optional(),
    reason: accessReasonSchema,
  })
  .strict();
export type GrantCustomerBranchAccessInput = z.infer<typeof grantCustomerBranchAccessSchema>;

export const revokeCustomerBranchAccessSchema = z.object({ reason: accessReasonSchema }).strict();
export type RevokeCustomerBranchAccessInput = z.infer<typeof revokeCustomerBranchAccessSchema>;

// 409 CUSTOMER_ALREADY_EXISTS details: which identifier matched and where
// the existing profile lives. customerId is present only when the caller
// can already open that profile; otherwise they ask ACCOUNTING / GM for
// branch access, quoting customerNo.
export type CustomerConflictField = 'nationalId' | 'taxNo' | 'phone';
export type CustomerConflictDetails = {
  field: CustomerConflictField;
  customerNo: string;
  homeBranchName: string;
  customerId: string | null;
};
