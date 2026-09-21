import { z } from 'zod';

export const currencySchema = z
  .string()
  .regex(/^[A-Z]{3}$/, 'Currency must be an ISO 4217 alpha-3 code')
  .brand<'Currency'>();

export type Currency = z.infer<typeof currencySchema>;

export const parseCurrency = (value: string): Currency => currencySchema.parse(value);
