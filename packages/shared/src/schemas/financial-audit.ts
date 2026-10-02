import { z } from 'zod';

import { paginationSchema } from './common.js';

// The financial audit trail: the audit_logs actions that move money or debt.
// Every one is written inside the business transaction it records (INV-8).
// Customer, user, document and security events stay off this screen — the
// security screen (security-audit.ts) covers the latter.
export const FINANCIAL_AUDIT_ACTIONS = [
  'file.create',
  'file.cancel',
  'plan.activate',
  'collection.post',
  'collection.cancel',
  'collection.correct',
  'refund.issue',
  'advance.apply',
  'ledger.debt_backfill',
] as const;
export const financialAuditActionSchema = z.enum(FINANCIAL_AUDIT_ACTIONS);
export type FinancialAuditAction = z.infer<typeof financialAuditActionSchema>;

// A calendar day ("2026-10-02"), read as that whole day in İstanbul — so
// dateTo=2026-10-02 includes everything up to 23:59:59 that day.
const isoDaySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD')
  .refine((s) => {
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
  }, 'Invalid calendar date');

export const financialAuditQuerySchema = paginationSchema
  .extend({
    action: financialAuditActionSchema.optional(),
    userId: z.string().uuid().optional(),
    dateFrom: isoDaySchema.optional(),
    dateTo: isoDaySchema.optional(),
  })
  .refine((q) => !q.dateFrom || !q.dateTo || q.dateFrom <= q.dateTo, {
    message: 'dateFrom must not be after dateTo',
    path: ['dateFrom'],
  });
export type FinancialAuditQueryInput = z.infer<typeof financialAuditQuerySchema>;

// Money: minor-unit (kuruş) decimal string, TRY; null when the action moves
// no single amount (plan activation) or the record no longer carries one.
export type FinancialAuditEntry = {
  id: string;
  occurredAt: string; // ISO instant
  action: FinancialAuditAction;
  user: { id: string; name: string } | null; // null: system / migration
  file: { id: string; fileNo: string } | null;
  // name is withheld from SYSTEM_ADMIN, who has no access to customer data (§13.2).
  customer: { id: string; customerNo: string; name: string | null } | null;
  amount: string | null;
  currency: 'TRY';
  reason: string | null;
  details: FinancialAuditDetails;
};

export type FinancialAuditDetails = {
  allocationCount?: number; // installments a posting/reversal touched
  installmentCount?: number; // plan activation
  downPayment?: string; // minor units; plan activation / file opening
  mode?: string; // collection posting mode (AUTO, TARGET_LAST_OPEN, MANUAL, …)
  replacesCollectionId?: string; // collection correction
};

export type FinancialAuditPage = {
  items: FinancialAuditEntry[];
  total: number;
  page: number;
  pageSize: number;
};

// The people who appear in the trail — the user filter's options.
export type FinancialAuditActor = { id: string; name: string };
