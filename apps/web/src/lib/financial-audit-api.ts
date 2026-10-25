import type { FinancialAuditAction, FinancialAuditActor, FinancialAuditPage } from '@alacak-takip/shared';

import { apiClient } from './api-client';




export type FinancialAuditParams = {
  action?: FinancialAuditAction;
  userId?: string;
  dateFrom?: string; 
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
