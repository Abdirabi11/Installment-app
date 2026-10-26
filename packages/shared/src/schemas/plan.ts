import { z } from 'zod';

import { minorUnitsSchema } from './file.js';

export const planTypeSchema = z.enum(['EQUAL', 'CUSTOM', 'HYBRID']);
export type PlanTypeInput = z.infer<typeof planTypeSchema>;

export const intervalTypeSchema = z.enum(['WEEKLY', 'BIWEEKLY', 'MONTHLY', 'BIMONTHLY', 'QUARTERLY', 'CUSTOM']);
export type IntervalTypeInput = z.infer<typeof intervalTypeSchema>;

export const paymentMethodSchema = z.enum(['CASH', 'TRANSFER', 'EFT', 'CREDIT_CARD', 'CHEQUE', 'PROMISSORY_NOTE', 'OTHER']);
export type PaymentMethodInput = z.infer<typeof paymentMethodSchema>;

const isLeapYear = (year: number): boolean => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;
const isValidCalendarDate = (year: number, month: number, day: number): boolean => {
  if (month < 1 || month > 12 || day < 1) return false;
  const max = month === 2 && isLeapYear(year) ? 29 : (DAYS_IN_MONTH[month - 1] ?? 31);
  return day <= max;
};

// Mirrors packages/domain's LocalDate shape exactly — shared cannot import
// from domain (zero deps beyond zod), so this is a deliberate, small
// duplication rather than a wrong-direction dependency.
export const localDateSchema = z
  .object({
    year: z.number().int().min(2000).max(2100),
    month: z.number().int().min(1).max(12),
    day: z.number().int().min(1).max(31),
  })
  .refine((d) => isValidCalendarDate(d.year, d.month, d.day), { message: 'Invalid calendar date' });
export type LocalDateInput = z.infer<typeof localDateSchema>;

const customLineSchema = z.object({ dueDate: localDateSchema, amount: minorUnitsSchema });

export const createPlanSchema = z.object({
  planType: planTypeSchema,
  count: z.number().int().positive(),
  intervalType: intervalTypeSchema,
  firstDueDate: localDateSchema,
  fixedDueDay: z.number().int().min(1).max(31).optional(),
  customLines: z.array(customLineSchema).optional(),
});
export type CreatePlanInput = z.infer<typeof createPlanSchema>;

// Only required when the file's downPayment > 0 — enforced in the service,
// since Zod can't see DB state to make the field conditionally required.
export const activatePlanSchema = z.object({
  downPaymentMethod: paymentMethodSchema.optional(),
  downPaymentAccountId: z.string().uuid().optional(),
});
export type ActivatePlanInput = z.infer<typeof activatePlanSchema>;
