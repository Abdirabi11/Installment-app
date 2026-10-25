import { z } from 'zod';

import { DATE_RANGE_ERROR, dateRangeIsOrdered, listFilterFields, paginationSchema } from './common.js';

export const customerTypeSchema = z.enum(['INDIVIDUAL', 'COMPANY']);
export type CustomerTypeInput = z.infer<typeof customerTypeSchema>;

export const riskLevelSchema = z.enum(['LOW', 'MEDIUM', 'HIGH', 'VERY_HIGH']);
export type RiskLevelInput = z.infer<typeof riskLevelSchema>;



const nationalIdSchema = z.string().regex(/^\d{11}$/, 'nationalId must be 11 digits');
const passportNoSchema = z.string().regex(/^[A-Za-z0-9]{3,20}$/, 'passportNo must be 3-20 alphanumeric characters');
const taxNoSchema = z.string().regex(/^\d{10,11}$/, 'taxNo must be 10 or 11 digits');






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
  
  
  preferredLanguage: z.enum(['TR', 'EN']).optional(),
  communicationConsent: z.boolean().optional(),
  channelPreference: z.enum(['SMS', 'EMAIL']).optional(),
});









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





export const updateCustomerSchema = customerBaseSchema.omit({ customerNo: true }).partial();
export type UpdateCustomerInput = z.infer<typeof updateCustomerSchema>;





export const searchCustomerQuerySchema = paginationSchema
  .extend({
    q: z.string().min(1).max(255).optional(),
    riskLevel: riskLevelSchema.optional(),
    ...listFilterFields,
  })
  .strict()
  .refine(dateRangeIsOrdered, DATE_RANGE_ERROR);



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





export type CustomerConflictField = 'nationalId' | 'taxNo' | 'phone';
export type CustomerConflictDetails = {
  field: CustomerConflictField;
  customerNo: string;
  homeBranchName: string;
  customerId: string | null;
};
