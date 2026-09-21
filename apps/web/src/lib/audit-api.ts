import { apiClient } from './api-client';
import type { SecurityAuditLogParams, SecurityAuditLogResult } from './audit-types';

// rbacMiddleware('MANAGE_USERS') restricts this to SYSTEM_ADMIN server-side
// — the actual authorization boundary. The page itself also checks the
// role client-side before ever calling this (see admin/audit-logs/page.tsx)
// so a non-admin gets an immediate 403 state instead of a round-trip.
export const getAuditLogs = async (params: SecurityAuditLogParams): Promise<SecurityAuditLogResult> => {
  const response = await apiClient.get<SecurityAuditLogResult>('/admin/audit-logs', { params });
  return response.data;
};
