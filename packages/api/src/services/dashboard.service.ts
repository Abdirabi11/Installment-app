import type { DashboardFilterInput } from '@alacak-takip/shared';

import { redis } from '../redis.js';
import { type DashboardKpiFilters, type DashboardKpis, getDashboardKpis } from '../repositories/sql/reports.repository.js';
import type { AuthContext } from '../security/authContext.js';
import { resolveBranchStaffScope } from '../security/scope.js';
import { istanbulDbDate } from './localDate.util.js';

const CACHE_TTL_SECONDS = 60;
const CACHE_KEY_PREFIX = 'dashboard:v1';






const resolveScope = (auth: AuthContext, filters: DashboardFilterInput): DashboardKpiFilters => {
  const { branchId, staffId } = resolveBranchStaffScope(auth, filters);
  return {
    ...(branchId !== undefined ? { branchId } : {}),
    ...(staffId !== undefined ? { staffId } : {}),
    ...(filters.riskLevel !== undefined ? { riskLevel: filters.riskLevel } : {}),
    ...(filters.fileStatus !== undefined ? { fileStatus: filters.fileStatus } : {}),
  };
};

const isoDate = (d: Date): string => d.toISOString().slice(0, 10);

const cacheKey = (scope: DashboardKpiFilters, dateFrom: Date, dateTo: Date, asOf: Date): string =>
  [
    CACHE_KEY_PREFIX,
    scope.branchId ?? 'ALL',
    scope.staffId ?? 'ALL',
    scope.riskLevel ?? 'ALL',
    scope.fileStatus ?? 'ALL',
    isoDate(dateFrom),
    isoDate(dateTo),
    isoDate(asOf), 
  ].join(':');

const startOfMonth = (d: Date): Date => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));





export const getDashboard = async (
  auth: AuthContext,
  filters: DashboardFilterInput,
  now: Date,
): Promise<DashboardKpis> => {
  const scope = resolveScope(auth, filters);
  
  
  const today = istanbulDbDate(now);
  const dateFrom = filters.dateFrom ?? startOfMonth(today);
  const dateTo = filters.dateTo ?? today;
  const key = cacheKey(scope, dateFrom, dateTo, today);

  const cached = await redis.get(key);
  if (cached) {
    return JSON.parse(cached) as DashboardKpis;
  }

  const kpis = await getDashboardKpis(today, dateFrom, dateTo, scope);
  await redis.set(key, JSON.stringify(kpis), 'EX', CACHE_TTL_SECONDS);
  return kpis;
};









export const invalidateDashboardCache = async (branchId: string, staffId?: string): Promise<void> => {
  const patterns = [
    `${CACHE_KEY_PREFIX}:${branchId}:*`,
    `${CACHE_KEY_PREFIX}:ALL:*`,
    ...(staffId ? [`${CACHE_KEY_PREFIX}:*:${staffId}:*`] : []),
  ];

  for (const pattern of patterns) {
    const stream = redis.scanStream({ match: pattern, count: 100 });
    const keys: string[] = [];
    for await (const chunk of stream as AsyncIterable<string[]>) {
      keys.push(...chunk);
    }
    if (keys.length > 0) {
      await redis.del(...keys);
    }
  }
};
