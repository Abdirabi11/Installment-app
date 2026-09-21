import { apiClient } from './api-client';
import type { DashboardFilters, DashboardKpis } from './dashboard-types';

export const getDashboard = async (filters: DashboardFilters): Promise<DashboardKpis> => {
  // undefined entries are dropped by axios's default paramsSerializer
  // rather than sent as the literal string "undefined" — every field here
  // is optional (dashboardFilterSchema on the server agrees).
  const response = await apiClient.get<DashboardKpis>('/dashboard', { params: filters });
  return response.data;
};
