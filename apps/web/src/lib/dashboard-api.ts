import { apiClient } from './api-client';
import type { DashboardFilters, DashboardKpis } from './dashboard-types';

export const getDashboard = async (filters: DashboardFilters): Promise<DashboardKpis> => {
  
  
  
  const response = await apiClient.get<DashboardKpis>('/dashboard', { params: filters });
  return response.data;
};
