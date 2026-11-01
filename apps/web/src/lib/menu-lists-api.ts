import type { LegalCandidateListDto, OverdueListDto, PlanListDto, RefundListDto } from '@alacak-takip/shared';

import { apiClient } from './api-client';

// §3 Ana Menü lists (menuLists.routes.ts). Undefined params are dropped.
type Params = Record<string, string | number | boolean | undefined>;
const clean = (p: Params): Params => Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined && v !== ''));

export const listPlans = async (params: Params): Promise<PlanListDto> => (await apiClient.get<PlanListDto>('/plans', { params: clean(params) })).data;
export const listOverdue = async (params: Params): Promise<OverdueListDto> => (await apiClient.get<OverdueListDto>('/overdue', { params: clean(params) })).data;
export const listLegalCandidates = async (params: Params): Promise<LegalCandidateListDto> =>
  (await apiClient.get<LegalCandidateListDto>('/legal/candidates', { params: clean(params) })).data;
export const listRefunds = async (params: Params): Promise<RefundListDto> => (await apiClient.get<RefundListDto>('/refunds', { params: clean(params) })).data;
