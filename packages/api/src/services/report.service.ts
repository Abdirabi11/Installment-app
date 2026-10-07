import type {
  AgingDrillThroughQueryInput,
  BranchOnlyFilterInput,
  CollectionReportQueryInput,
  FinancialSummaryQueryInput,
  StaffPerformanceQueryInput,
} from '@alacak-takip/shared';

import {
  getAgingDrillThrough,
  getAgingReport,
  getCashFlowProjection,
  getCollectionReport,
  getFinancialSummary,
  getStaffPerformance,
  type AgingDrillThroughPage,
  type AgingReportRow,
  type CashFlowRow,
  type CollectionReportRow,
  type FinancialSummaryRow,
  type StaffPerformanceRow,
} from '../repositories/sql/reports.repository.js';
import type { AuthContext } from '../security/authContext.js';
import { resolveBranchStaffScope } from '../security/scope.js';
import { istanbulDbDate } from './localDate.util.js';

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
