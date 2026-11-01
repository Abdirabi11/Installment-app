import { z } from 'zod';

import { AGING_CLASS_CODES, type AgingClassCode } from './aging-classes.js';
import { DATE_RANGE_ERROR, dateRangeIsOrdered, listFilterFields, paginationSchema } from './common.js';
import { receivableTypeSchema } from './file.js';

// §3 Ana Menü — the list screens the menu needs besides the existing ones.

// ── Taksit Planları ─────────────────────────────────────────────────────────
// GET /plans — every installment plan in scope (§13.1, via its file): file,
// customer, version, status, next due date and open amount. Default: the
// plans in force (ACTIVE).
export const planListStatusSchema = z.enum(['DRAFT', 'ACTIVE', 'SUPERSEDED', 'CANCELLED', 'COMPLETED']);
export const listPlansQuerySchema = paginationSchema
  .extend({
    status: planListStatusSchema.optional(),
    type: receivableTypeSchema.optional(),
    // File number or customer name.
    q: z.string().trim().min(1).max(100).optional(),
    // Only plans with something still owed / overdue.
    overdueOnly: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
    ...listFilterFields,
  })
  .strict()
  .refine(dateRangeIsOrdered, DATE_RANGE_ERROR);
export type ListPlansQuery = z.infer<typeof listPlansQuerySchema>;

export type PlanListItem = {
  planId: string;
  fileId: string;
  fileNo: string;
  customerId: string;
  customerName: string;
  branchId: string;
  type: 'TEDAVI' | 'ORTODONTI';
  version: number;
  status: string;
  changeKind: string;
  installmentCount: number;
  activatedAt: string | null;
  // The earliest still-owed installment's effective (§8.1) due date.
  nextDueDate: string | null;
  openAmount: string; // kuruş
  overdueAmount: string; // kuruş
  currency: string;
};
export type PlanListDto = { items: PlanListItem[]; total: number; page: number; pageSize: number };

// ── Gecikmiş Alacaklar (§20 classes) ────────────────────────────────────────
// GET /overdue — overdue installments of ACTIVE files / ACTIVE plans in
// scope, each in its §20 class (Sistem Ayarları), with the per-class totals.
export const listOverdueQuerySchema = paginationSchema
  .extend({
    agingClass: z.enum(AGING_CLASS_CODES).optional(),
    type: receivableTypeSchema.optional(),
    branchId: z.string().uuid().optional(),
    staffId: z.string().uuid().optional(),
  })
  .strict();
export type ListOverdueQuery = z.infer<typeof listOverdueQuerySchema>;

export type OverdueClassSummary = {
  code: AgingClassCode;
  label: string;
  rangeLabel: string;
  minDays: number;
  maxDays: number | null;
  installmentCount: number;
  fileCount: number;
  amount: string; // kuruş, TRY
};

export type OverdueItem = {
  installmentId: string;
  fileId: string;
  fileNo: string;
  customerId: string;
  customerName: string;
  type: 'TEDAVI' | 'ORTODONTI';
  seq: number;
  effectiveDueDate: string;
  daysOverdue: number;
  agingClass: AgingClassCode;
  openAmount: string;
  currency: string;
  assignedUserId: string | null;
  legalStatus: string;
};
export type OverdueListDto = { classes: OverdueClassSummary[]; items: OverdueItem[]; total: number; page: number; pageSize: number };

// ── Hukuki Takip Adayları (§26, phase 2 per §42: read-only) ────────────────
// GET /legal/candidates — ACTIVE files with an installment in the last §20
// class (the hukuki takip eşiği, default 90+ days), the §26 fields that
// exist before the transfer itself: debt, overdue amount, last payment,
// last contact.
export const listLegalCandidatesQuerySchema = paginationSchema
  .extend({
    type: receivableTypeSchema.optional(),
    branchId: z.string().uuid().optional(),
  })
  .strict();
export type ListLegalCandidatesQuery = z.infer<typeof listLegalCandidatesQuerySchema>;

export type LegalCandidateItem = {
  fileId: string;
  fileNo: string;
  customerId: string;
  customerName: string;
  branchId: string;
  type: 'TEDAVI' | 'ORTODONTI';
  legalStatus: string;
  maxDaysOverdue: number;
  openAmount: string; // Borç Tutarı
  overdueAmount: string; // Gecikmiş Tutar
  lastPaymentAt: string | null; // Son Ödeme
  lastContactAt: string | null; // Son Görüşme
  currency: string;
};
export type LegalCandidateListDto = { thresholdDays: number; items: LegalCandidateItem[]; total: number; page: number; pageSize: number };

// ── İadeler (§18) ──────────────────────────────────────────────────────────
export const listRefundsQuerySchema = paginationSchema
  .extend({
    customerId: z.string().uuid().optional(),
    fileId: z.string().uuid().optional(),
    ...listFilterFields,
  })
  .strict()
  .refine(dateRangeIsOrdered, DATE_RANGE_ERROR);
export type ListRefundsQuery = z.infer<typeof listRefundsQuerySchema>;

// §18: İade Tarihi, Tutar, İade Nedeni, Ödeme Yöntemi, Banka / Kasa,
// Onaylayan, Dekont / Belge.
export type RefundListItem = {
  id: string;
  fileId: string;
  fileNo: string;
  customerId: string;
  customerName: string;
  refundedAt: string;
  amount: string;
  currency: string;
  reason: string;
  method: string;
  accountId: string | null;
  approvedBy: { id: string; fullName: string | null };
  createdBy: { id: string; fullName: string | null };
  documentId: string | null;
  createdAt: string;
};
export type RefundListDto = { items: RefundListItem[]; total: number; page: number; pageSize: number };
