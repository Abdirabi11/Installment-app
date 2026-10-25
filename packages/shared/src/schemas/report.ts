import { z } from 'zod';

import { paginationSchema } from './common.js';
import { riskLevelSchema } from './customer.js';
import { fileStatusSchema } from './file.js';
import { paymentMethodSchema } from './plan.js';



const dateQuerySchema = z.coerce.date();

export const reportDateRangeSchema = z.object({
  dateFrom: dateQuerySchema,
  dateTo: dateQuerySchema,
});
export type ReportDateRangeInput = z.infer<typeof reportDateRangeSchema>;





export const dashboardFilterSchema = z.object({
  branchId: z.string().uuid().optional(),
  staffId: z.string().uuid().optional(),
  dateFrom: dateQuerySchema.optional(),
  dateTo: dateQuerySchema.optional(),
  riskLevel: riskLevelSchema.optional(),
  fileStatus: fileStatusSchema.optional(),
});
export type DashboardFilterInput = z.infer<typeof dashboardFilterSchema>;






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





export const requestExportSchema = z.object({
  reportType: reportTypeSchema,
  format: exportFormatSchema,
  dateFrom: dateQuerySchema.optional(),
  dateTo: dateQuerySchema.optional(),
  branchId: z.string().uuid().optional(),
  staffId: z.string().uuid().optional(),
  
  
  method: paymentMethodSchema.optional(),
});
export type RequestExportInput = z.infer<typeof requestExportSchema>;

export const exportJobIdParamSchema = z.object({
  jobId: z.string().min(1),
});
export type ExportJobIdParamInput = z.infer<typeof exportJobIdParamSchema>;
