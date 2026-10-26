import type { FinancialAuditAction, FinancialAuditActor, FinancialAuditPage } from '@alacak-takip/shared';

import { apiClient } from './api-client';

// rbacMiddleware('VIEW_FINANCIAL_AUDIT') limits these to SYSTEM_ADMIN and
// GENERAL_MANAGER server-side; the page checks the role first so other
// roles never send the request.
export type FinancialAuditParams = {
  action?: FinancialAuditAction;
  userId?: string;
  dateFrom?: string; // YYYY-MM-DD, a whole İstanbul day
  dateTo?: string;
  page?: number;
  pageSize?: number;
};

export const financialAuditKeys = {
  all: ['financial-audit'] as const,
  list: (params: FinancialAuditParams) => ['financial-audit', 'list', params] as const,
  actors: ['financial-audit', 'actors'] as const,
};

export const getFinancialAudit = async (params: FinancialAuditParams): Promise<FinancialAuditPage> =>
  (await apiClient.get<FinancialAuditPage>('/admin/financial-audit', { params })).data;

export const getFinancialAuditActors = async (): Promise<FinancialAuditActor[]> =>
  (await apiClient.get<{ items: FinancialAuditActor[] }>('/admin/financial-audit/actors')).data.items;
