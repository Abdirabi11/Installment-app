import { z } from 'zod';

import { paginationSchema } from './common.js';
import { riskLevelSchema } from './customer.js';
import { fileStatusSchema } from './file.js';
import { paymentMethodSchema } from './plan.js';

// Coerces query-string dates ("2026-09-01") into real Date objects — every
// report query needs a bounded window, never an unbounded table scan.
const dateQuerySchema = z.coerce.date();

export const reportDateRangeSchema = z.object({
  dateFrom: dateQuerySchema,
  dateTo: dateQuerySchema,
});
export type ReportDateRangeInput = z.infer<typeof reportDateRangeSchema>;

// §4's "10 indicators, 6 filters" dashboard query. All six filters are
// optional — role-based scope (branch/assignment) already narrows the data;
// these refine within that scope. branchId/staffId beyond the caller's own
// scope are rejected in the service layer, not here.
export const dashboardFilterSchema = z.object({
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
  branchId: z.string().uuid().optional(),
  staffId: z.string().uuid().optional(),
  method: paymentMethodSchema.optional(),
  groupBy: collectionReportGroupBySchema.default('DAY'),
});
export type CollectionReportQueryInput = z.infer<typeof collectionReportQuerySchema>;

export const branchOnlyFilterSchema = z.object({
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
  branchId: z.string().uuid().optional(),
});
export type FinancialSummaryQueryInput = z.infer<typeof financialSummaryQuerySchema>;

export const staffPerformanceQuerySchema = reportDateRangeSchema.extend({
  branchId: z.string().uuid().optional(),
});
export type StaffPerformanceQueryInput = z.infer<typeof staffPerformanceQuerySchema>;

// Vadeye Göre Aylık Özet — per installment due month: what fell due, what
// has been paid of those installments, and the difference. The range is
// widened to whole months server-side (wholeMonthRange in the domain), and
// capped so one request can't ask for decades.
export const MONTHLY_SUMMARY_MAX_MONTHS = 36;
export const monthlySummaryQuerySchema = reportDateRangeSchema.extend({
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
]);
export type ReportTypeInput = z.infer<typeof reportTypeSchema>;

export const exportFormatSchema = z.enum(['CSV', 'EXCEL', 'PDF']);
export type ExportFormatInput = z.infer<typeof exportFormatSchema>;

// The export endpoint's body: which report, which format, and the same
// filter shape the live report endpoints take (every field optional here —
// a missing dateFrom/dateTo means "no date restriction", validated more
// strictly per-report in the repository layer where it matters).
export const requestExportSchema = z.object({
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
