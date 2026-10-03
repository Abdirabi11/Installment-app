import type { ExecutiveDailyCollections, ExecutiveSummary } from '@alacak-takip/shared';
import { useQuery } from '@tanstack/react-query';

import { apiClient } from './api-client';

type Window = { dateFrom?: string | undefined; dateTo?: string | undefined };

// GET /dashboard/executive (GENERAL_MANAGER / ACCOUNTING). Under the
// ['dashboard'] key so a posted collection or a dashboard:invalidate push
// refreshes it with the KPIs.
export const useExecutiveSummary = (window: Window, enabled: boolean) =>
  useQuery({
    queryKey: ['dashboard', 'executive', window.dateFrom ?? null, window.dateTo ?? null],
    queryFn: async () => {
      const params = {
        ...(window.dateFrom ? { dateFrom: window.dateFrom } : {}),
        ...(window.dateTo ? { dateTo: window.dateTo } : {}),
      };
      return (await apiClient.get<ExecutiveSummary>('/dashboard/executive', { params })).data;
    },
    enabled,
  });

// GET /dashboard/executive/collections-daily — one month of the six-month
// collections chart, day by day. Fetched only once a bar is drilled into
// (month !== null); same ['dashboard'] key family so it refreshes with it.
export const useExecutiveDailyCollections = (month: string | null) =>
  useQuery({
    queryKey: ['dashboard', 'executive', 'daily', month],
    queryFn: async () =>
      (await apiClient.get<ExecutiveDailyCollections>('/dashboard/executive/collections-daily', { params: { month } })).data,
    enabled: month !== null,
  });
