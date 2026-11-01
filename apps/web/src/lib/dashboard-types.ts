import type { FileStatusInput, ReceivableTypeInput, RiskLevelInput } from '@alacak-takip/shared';

// GET /dashboard's response is the shared DTO (§4 KPIs, combined and per
// Alacak Türü). Every money field is kuruş as a decimal string.
export type { DashboardKpiFigures, DashboardKpis } from '@alacak-takip/shared';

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
  // §4 ALACAK TÜRÜ — set by the view switch (Tedavi / Ortodonti).
  receivableType?: ReceivableTypeInput;
};
