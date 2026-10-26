import type { FileStatusInput, RiskLevelInput } from '@alacak-takip/shared';

// Mirrors packages/api/src/repositories/sql/reports.repository.ts's
// DashboardKpis DTO exactly (§16 "Dashboard KPIs (10 indicators, 6
// filters)" — the repository actually returns eleven fields; this type
// follows the real response, not the section's rounder count). Every
// *Amount/*Balance/*Collected field is bigint minor units (kuruş)
// serialized as a decimal string, because JSON has no bigint — see
// lib/dashboard-money.ts for turning these back into Money.
export type DashboardKpis = {
  totalFileCount: number;
  activeFileCount: number;
  overdueFileCount: number;
  totalOutstandingBalance: string;
  totalOverdueAmount: string;
  totalCollectedToday: string;
  totalCollectedInPeriod: string;
  openTaskCount: number;
  pendingPromiseCount: number;
  highRiskCustomerCount: number;
  averageRiskScore: number;
};

// The wire shape sent to GET /dashboard — plain strings/enums, exactly what
// an <input type="date">/<select> produces and what dashboardFilterSchema
// (packages/shared) parses back on the server. Deliberately not
// DashboardFilterInput (packages/shared's own inferred type): that type's
// dateFrom/dateTo are `Date`, the schema's *parsed output* shape, not the
// string a query param actually carries on the way in.
export type DashboardFilters = {
  branchId?: string;
  staffId?: string;
  dateFrom?: string;
  dateTo?: string;
  riskLevel?: RiskLevelInput;
  fileStatus?: FileStatusInput;
};
