import type { FileStatusInput, RiskLevelInput } from '@alacak-takip/shared';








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







export type DashboardFilters = {
  branchId?: string;
  staffId?: string;
  dateFrom?: string;
  dateTo?: string;
  riskLevel?: RiskLevelInput;
  fileStatus?: FileStatusInput;
};
