import { z } from 'zod';

import { paginationSchema } from './common.js';
import { riskLevelSchema } from './customer.js';
import { fileStatusSchema, receivableTypeSchema } from './file.js';
import { paymentMethodSchema } from './plan.js';

// Coerces query-string dates ("2026-09-01") into real Date objects — every
// report query needs a bounded window, never an unbounded table scan.
const dateQuerySchema = z.coerce.date();

export const reportDateRangeSchema = z.object({
  dateFrom: dateQuerySchema,
  dateTo: dateQuerySchema,
});
export type ReportDateRangeInput = z.infer<typeof reportDateRangeSchema>;

// §4's dashboard query (Şube, Tarih Aralığı, Sorumlu Personel, Alacak
// Türü, plus risk level and file status). All filters are
// optional — role-based scope (branch/assignment) already narrows the data;
// these refine within that scope. branchId/staffId beyond the caller's own
// scope are rejected in the service layer, not here.
export const dashboardFilterSchema = z.object({
  // §4 ALACAK TÜRÜ: narrows every figure to Tedavi or Ortodonti files.
  receivableType: receivableTypeSchema.optional(),
  branchId: z.string().uuid().optional(),
  staffId: z.string().uuid().optional(),
  dateFrom: dateQuerySchema.optional(),
  dateTo: dateQuerySchema.optional(),
  riskLevel: riskLevelSchema.optional(),
  fileStatus: fileStatusSchema.optional(),
});
export type DashboardFilterInput = z.infer<typeof dashboardFilterSchema>;

// Banko Ekranı — the front-desk lists on a branch user's dashboard. Scope
// comes from the token only (§13.1): an agent sees their own portfolio, a
// branch manager their branch. TODAY / WEEK: the next 7 days (expected) or
// the last 7 days (collected), today included. The overdue list has no
// window: everything still unpaid past its due date.
export const frontDeskWindowSchema = z.enum(['TODAY', 'WEEK']);
export type FrontDeskWindowInput = z.infer<typeof frontDeskWindowSchema>;

export const frontDeskListQuerySchema = paginationSchema.extend({
  window: frontDeskWindowSchema.default('WEEK'),
});
export type FrontDeskListQueryInput = z.infer<typeof frontDeskListQuerySchema>;

export const collectionReportGroupBySchema = z.enum(['DAY', 'WEEK', 'MONTH']);
export type CollectionReportGroupByInput = z.infer<typeof collectionReportGroupBySchema>;

export const collectionReportQuerySchema = reportDateRangeSchema.extend({
  // §4 ALACAK TÜRÜ: narrows every figure to Tedavi or Ortodonti files.
  receivableType: receivableTypeSchema.optional(),
  branchId: z.string().uuid().optional(),
  staffId: z.string().uuid().optional(),
  method: paymentMethodSchema.optional(),
  groupBy: collectionReportGroupBySchema.default('DAY'),
});
export type CollectionReportQueryInput = z.infer<typeof collectionReportQuerySchema>;

export const branchOnlyFilterSchema = z.object({
  // §4 ALACAK TÜRÜ: narrows every figure to Tedavi or Ortodonti files.
  receivableType: receivableTypeSchema.optional(),
  branchId: z.string().uuid().optional(),
});
export type BranchOnlyFilterInput = z.infer<typeof branchOnlyFilterSchema>;

// Aging report and cash-flow projection are point-in-time snapshots (as of
// today), not historical windows — no date range to validate.
// Paginated (same page/pageSize contract as every other list endpoint, max
// 100 per page): a SERIOUS bucket across all branches can hold tens of
// thousands of installments, and an unbounded result was one request away
// from a multi-megabyte response and a long-running query.
export const agingDrillThroughQuerySchema = branchOnlyFilterSchema.merge(paginationSchema).extend({
  bucket: z.string().min(1).max(64),
});
export type AgingDrillThroughQueryInput = z.infer<typeof agingDrillThroughQuerySchema>;

export const financialSummaryQuerySchema = reportDateRangeSchema.extend({
  // §4 ALACAK TÜRÜ: narrows every figure to Tedavi or Ortodonti files.
  receivableType: receivableTypeSchema.optional(),
  branchId: z.string().uuid().optional(),
});
export type FinancialSummaryQueryInput = z.infer<typeof financialSummaryQuerySchema>;

export const staffPerformanceQuerySchema = reportDateRangeSchema.extend({
  // §4 ALACAK TÜRÜ: narrows every figure to Tedavi or Ortodonti files.
  receivableType: receivableTypeSchema.optional(),
  branchId: z.string().uuid().optional(),
});
export type StaffPerformanceQueryInput = z.infer<typeof staffPerformanceQuerySchema>;

// Vadeye Göre Aylık Özet — per installment due month: what fell due, what
// has been paid of those installments, and the difference. The range is
// widened to whole months server-side (wholeMonthRange in the domain), and
// capped so one request can't ask for decades.
export const MONTHLY_SUMMARY_MAX_MONTHS = 36;
export const monthlySummaryQuerySchema = reportDateRangeSchema.extend({
  // §4 ALACAK TÜRÜ: narrows every figure to Tedavi or Ortodonti files.
  receivableType: receivableTypeSchema.optional(),
  branchId: z.string().uuid().optional(),
  staffId: z.string().uuid().optional(),
});
export type MonthlySummaryQueryInput = z.infer<typeof monthlySummaryQuerySchema>;

export const reportTypeSchema = z.enum([
  'FINANCIAL_SUMMARY',
  'COLLECTION_REPORT',
  'AGING_REPORT',
  'CASH_FLOW',
  'STAFF_PERFORMANCE',
  'MONTHLY_SUMMARY',
  // §32 Şube Performansı (per branch: Vadesi Gelen, Tahsil Edilen, Tahsilat
  // Oranı, Gecikmiş Alacak, 30+ Gün Gecikmiş, Hukuki Takip, Yapılandırılmış Borç).
  'BRANCH_PERFORMANCE',
  // §20 / §3 Gecikmiş Alacaklar by gecikme sınıfı.
  'OVERDUE_CLASSES',
  // Borç Azaltma / Silme Raporu (client, 2026-11-01): every approved
  // reduction and write-off in the period — who asked, who approved, how
  // much and why.
  'DEBT_ADJUSTMENTS',
]);
export type ReportTypeInput = z.infer<typeof reportTypeSchema>;

// What the report renderers can lay out: every report type, plus the
// customer account statement (Ekstre, §19) — rendered by GET
// /statements/export, not by the report-export queue.
export type RenderableReportType = ReportTypeInput | 'ACCOUNT_STATEMENT';

// GET /reports/debt-adjustments — Borç Azaltma / Silme Raporu.
export const debtAdjustmentReportQuerySchema = reportDateRangeSchema.extend({
  // §4 ALACAK TÜRÜ: narrows every figure to Tedavi or Ortodonti files.
  receivableType: receivableTypeSchema.optional(),
  branchId: z.string().uuid().optional(),
});
export type DebtAdjustmentReportQueryInput = z.infer<typeof debtAdjustmentReportQuerySchema>;

export const exportFormatSchema = z.enum(['CSV', 'EXCEL', 'PDF']);
export type ExportFormatInput = z.infer<typeof exportFormatSchema>;

// The export endpoint's body: which report, which format, and the same
// filter shape the live report endpoints take (every field optional here —
// a missing dateFrom/dateTo means "no date restriction", validated more
// strictly per-report in the repository layer where it matters).
export const requestExportSchema = z.object({
  // §4 ALACAK TÜRÜ: narrows every figure to Tedavi or Ortodonti files.
  receivableType: receivableTypeSchema.optional(),
  reportType: reportTypeSchema,
  format: exportFormatSchema,
  dateFrom: dateQuerySchema.optional(),
  dateTo: dateQuerySchema.optional(),
  branchId: z.string().uuid().optional(),
  staffId: z.string().uuid().optional(),
  // Collection report only, as on screen — without it an export of a
  // "Nakit"-filtered report silently contained every payment method.
  method: paymentMethodSchema.optional(),
});
export type RequestExportInput = z.infer<typeof requestExportSchema>;

export const exportJobIdParamSchema = z.object({
  jobId: z.string().min(1),
});
export type ExportJobIdParamInput = z.infer<typeof exportJobIdParamSchema>;

// GET /dashboard — §4 KPIs. Money: kuruş decimal strings; ratios: basis
// points (10000 = 100%), null when the denominator is zero. Under
// receivableType every figure counts that type only.
export type DashboardKpiFigures = {
  totalFileCount: number;
  activeFileCount: number;
  overdueFileCount: number;
  // Gecikmedeki Müşteri: customers with an overdue ACTIVE file in scope.
  overdueCustomerCount: number;
  // Toplam Alacak (open) = Vadesi Gelmemiş + Vadesi Geçmiş, ACTIVE files /
  // ACTIVE plan versions only.
  totalOutstandingBalance: string;
  notYetDueAmount: string;
  totalOverdueAmount: string;
  totalCollectedToday: string;
  // Bu Ay (the period) Tahsil Edilen — cash in, non-cancelled.
  totalCollectedInPeriod: string;
  // Bu Ay Tahsil Edilecek — installments due in the period, and what has
  // been paid of them; Tahsilat Oranı = paid / due.
  dueInPeriod: string;
  paidOfDueInPeriod: string;
  collectionRateBps: number | null;
  openTaskCount: number;
  // Ödeme Sözü: bekleyen, and tutulmayan (BROKEN) evaluated in the period.
  pendingPromiseCount: number;
  brokenPromiseCount: number;
  // §4 Bugünkü Ödeme Sözleri: PENDING, Söz Tarihi today.
  todayPromiseCount: number;
  // §4 Bugün Vadesi Gelen: open on installments whose (effective, §8.1)
  // due date is today.
  dueTodayAmount: string;
  // §4 Hukuki Takipteki Alacak: open balance of ACTIVE files in legal
  // follow-up (legalStatus TRANSFERRED / IN_PROCEEDINGS).
  legalFollowUpAmount: string;
  // §4 Risk Altındaki Alacak: overdue from the §20 "Yüksek Risk" class on
  // (default 31+ days late) — the classes come from Sistem Ayarları.
  atRiskAmount: string;
  highRiskCustomerCount: number;
  averageRiskScore: number;
};

// Per type: the same figures for Tedavi and Ortodonti files. File and
// money figures add up to the combined ones exactly. Customer-level ones
// (overdueCustomerCount, highRiskCustomerCount, averageRiskScore) do not
// have to: a customer with files of both types appears under both. A
// promise counts under the type of its file; one taken without a file
// counts only in the combined figure.
export type DashboardKpis = DashboardKpiFigures & {
  receivableType: 'TEDAVI' | 'ORTODONTI' | null;
  byType: { TEDAVI: DashboardKpiFigures; ORTODONTI: DashboardKpiFigures };
};

export const branchPerformanceQuerySchema = reportDateRangeSchema.extend({
  branchId: z.string().uuid().optional(),
  receivableType: receivableTypeSchema.optional(),
});
export type BranchPerformanceQueryInput = z.infer<typeof branchPerformanceQuerySchema>;
