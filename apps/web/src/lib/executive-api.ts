import type { ExecutiveSummary } from '@alacak-takip/shared';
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
