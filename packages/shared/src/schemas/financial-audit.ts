import { z } from 'zod';

import { isoDaySchema, paginationSchema } from './common.js';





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



export type FinancialAuditEntry = {
  id: string;
  occurredAt: string; 
  action: FinancialAuditAction;
  user: { id: string; name: string } | null; 
  file: { id: string; fileNo: string } | null;
  
  customer: { id: string; customerNo: string; name: string | null } | null;
  amount: string | null;
  currency: 'TRY';
  reason: string | null;
  details: FinancialAuditDetails;
};

export type FinancialAuditDetails = {
  allocationCount?: number; 
  installmentCount?: number; 
  downPayment?: string; 
  mode?: string; 
  replacesCollectionId?: string; 
};

export type FinancialAuditPage = {
  items: FinancialAuditEntry[];
  total: number;
  page: number;
  pageSize: number;
};


export type FinancialAuditActor = { id: string; name: string };
