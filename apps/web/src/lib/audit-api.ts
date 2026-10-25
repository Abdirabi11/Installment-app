import { apiClient } from './api-client';
import type { SecurityAuditLogParams, SecurityAuditLogResult } from './audit-types';





export const getAuditLogs = async (params: SecurityAuditLogParams): Promise<SecurityAuditLogResult> => {
  const response = await apiClient.get<SecurityAuditLogResult>('/admin/audit-logs', { params });
  return response.data;
};
