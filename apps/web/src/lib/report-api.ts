import type { ReportTypeInput } from '@alacak-takip/shared';

import { apiClient } from './api-client';
import { idempotencyHeaders } from './idempotency';
import type {
  AgingDrillThroughPage,
  ExportStatusResult,
  ReportFilters,
  ReportRow,
  RequestExportInput,
  RequestExportResult,
} from './report-types';

// financial-summary/collections/staff-performance require dateFrom+dateTo
// (report.service.ts throws DATE_RANGE_REQUIRED server-side for the export
// endpoint if missing); aging/cash-flow are point-in-time snapshots and
// never take a date range — reports.repository.ts's own query comments.
const LIVE_REPORT_PATHS: Record<ReportTypeInput, string> = {
  FINANCIAL_SUMMARY: '/reports/financial-summary',
  COLLECTION_REPORT: '/reports/collections',
  AGING_REPORT: '/reports/aging',
  CASH_FLOW: '/reports/cash-flow',
  STAFF_PERFORMANCE: '/reports/staff-performance',
  MONTHLY_SUMMARY: '/reports/monthly-summary',
  DEBT_ADJUSTMENTS: '/reports/debt-adjustments',
  BRANCH_PERFORMANCE: '/reports/branch-performance',
  OVERDUE_CLASSES: '/reports/overdue-classes',
};

export const getReport = async (reportType: ReportTypeInput, filters: ReportFilters): Promise<ReportRow[]> => {
  const response = await apiClient.get<ReportRow[]>(LIVE_REPORT_PATHS[reportType], { params: filters });
  return response.data;
};

// §30 drill-through, paginated server-side (max 100 per page).
export const getAgingDrillThrough = async (params: {
  bucket: string;
  branchId?: string;
  receivableType?: 'TEDAVI' | 'ORTODONTI';
  page: number;
  pageSize: number;
}): Promise<AgingDrillThroughPage> => {
  const response = await apiClient.get<AgingDrillThroughPage>('/reports/aging/drill-through', { params });
  return response.data;
};

export const requestExport = async (input: RequestExportInput, idempotencyKey: string): Promise<RequestExportResult> => {
  const response = await apiClient.post<RequestExportResult>('/reports/exports', input, idempotencyHeaders(idempotencyKey));
  return response.data;
};

export const getExportStatus = async (jobId: string): Promise<ExportStatusResult> => {
  const response = await apiClient.get<ExportStatusResult>(`/reports/exports/${jobId}`);
  return response.data;
};
