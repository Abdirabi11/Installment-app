import { wholeMonthRange } from '@alacak-takip/domain';
import {
  MONTHLY_SUMMARY_MAX_MONTHS,
  type AgingDrillThroughQueryInput,
  type BranchOnlyFilterInput,
  type CollectionReportQueryInput,
  type FinancialSummaryQueryInput,
  type MonthlySummaryQueryInput,
  type StaffPerformanceQueryInput,
} from '@alacak-takip/shared';

import {
  getAgingDrillThrough,
  getAgingReport,
  getCashFlowProjection,
  getCollectionReport,
  getFinancialSummary,
  getMonthlySummary,
  getStaffPerformance,
  type AgingDrillThroughPage,
  type AgingReportRow,
  type CashFlowRow,
  type CollectionReportRow,
  type FinancialSummaryRow,
  type MonthlySummaryRow,
  type StaffPerformanceRow,
} from '../repositories/sql/reports.repository.js';
import type { AuthContext } from '../security/authContext.js';
import { DomainError } from '../security/errors.js';
import { resolveBranchStaffScope } from '../security/scope.js';
import { istanbulDbDate, localDateToJsDate, toLocalDate } from './localDate.util.js';

// §16/§13.1 — every live report endpoint goes through resolveBranchStaffScope
// before touching the repository layer, exactly like dashboard.service.ts
// and export.service.ts: VIEW_REPORTS (checked by rbacMiddleware) only
// establishes role eligibility, not which branch's numbers a caller may
// see — an agent passing another branch's id in the query string must not
// get that branch's report.
export const getFinancialSummaryReport = async (
  auth: AuthContext,
  query: FinancialSummaryQueryInput,
): Promise<FinancialSummaryRow[]> => {
  const scope = resolveBranchStaffScope(auth, query);
  return getFinancialSummary(query.dateFrom, query.dateTo, scope.branchId);
};

export const getCollectionReportView = async (
  auth: AuthContext,
  query: CollectionReportQueryInput,
): Promise<CollectionReportRow[]> => {
  const scope = resolveBranchStaffScope(auth, query);
  return getCollectionReport(query.dateFrom, query.dateTo, query.groupBy, {
    ...(scope.branchId !== undefined ? { branchId: scope.branchId } : {}),
    ...(scope.staffId !== undefined ? { staffId: scope.staffId } : {}),
    ...(query.method !== undefined ? { method: query.method } : {}),
  });
};

export const getAgingReportView = async (auth: AuthContext, query: BranchOnlyFilterInput): Promise<AgingReportRow[]> => {
  const scope = resolveBranchStaffScope(auth, query);
  return getAgingReport(istanbulDbDate(new Date()), scope.branchId);
};

export const getAgingDrillThroughView = async (
  auth: AuthContext,
  query: AgingDrillThroughQueryInput,
): Promise<AgingDrillThroughPage> => {
  const scope = resolveBranchStaffScope(auth, query);
  return getAgingDrillThrough(istanbulDbDate(new Date()), query.bucket, scope.branchId, { page: query.page, pageSize: query.pageSize });
};

export const getCashFlowProjectionView = async (auth: AuthContext, query: BranchOnlyFilterInput): Promise<CashFlowRow[]> => {
  const scope = resolveBranchStaffScope(auth, query);
  return getCashFlowProjection(istanbulDbDate(new Date()), scope.branchId);
};

export const getStaffPerformanceView = async (
  auth: AuthContext,
  query: StaffPerformanceQueryInput,
): Promise<StaffPerformanceRow[]> => {
  const scope = resolveBranchStaffScope(auth, query);
  return getStaffPerformance(query.dateFrom, query.dateTo, scope.branchId);
};

// The requested days widened to whole months — shared by the live endpoint
// and the export worker so screen and file always cover the same months.
// dateFrom/dateTo are calendar days ("2026-05-10" -> UTC midnight).
export const monthlySummaryRange = (dateFrom: Date, dateTo: Date): { start: Date; end: Date } => {
  const range = wholeMonthRange(toLocalDate(dateFrom), toLocalDate(dateTo), MONTHLY_SUMMARY_MAX_MONTHS);
  if (!range.ok) {
    throw range.error === 'RANGE_INVERTED'
      ? new DomainError('DATE_RANGE_INVERTED', 'dateFrom must not be after dateTo')
      : new DomainError('DATE_RANGE_TOO_LONG', `The monthly summary covers at most ${MONTHLY_SUMMARY_MAX_MONTHS} months`);
  }
  return { start: localDateToJsDate(range.value.start), end: localDateToJsDate(range.value.end) };
};

// Vadeye Göre Aylık Özet. An agent sees their own portfolio, a branch
// manager their branch (optionally one person's files), accounting/GM any
// branch.
export const getMonthlySummaryView = async (auth: AuthContext, query: MonthlySummaryQueryInput): Promise<MonthlySummaryRow[]> => {
  const scope = resolveBranchStaffScope(auth, query);
  const { start, end } = monthlySummaryRange(query.dateFrom, query.dateTo);
  return getMonthlySummary(start, end, {
    ...(scope.branchId !== undefined ? { branchId: scope.branchId } : {}),
    ...(scope.staffId !== undefined ? { staffId: scope.staffId } : {}),
  });
};
