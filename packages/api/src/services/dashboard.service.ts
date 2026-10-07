import type { DashboardFilterInput } from '@alacak-takip/shared';

import { redis } from '../redis.js';
import { type DashboardKpiFilters, type DashboardKpis, getDashboardKpis } from '../repositories/sql/reports.repository.js';
import type { AuthContext } from '../security/authContext.js';
import { resolveBranchStaffScope } from '../security/scope.js';
import { istanbulDbDate } from './localDate.util.js';

const CACHE_TTL_SECONDS = 60;
const CACHE_KEY_PREFIX = 'dashboard:v1';

// §13.1 — the same scope rule as every other service: an agent sees only
// their own branch+assignment, a branch manager their whole branch,
// accounting/GM everything. resolveBranchStaffScope forces branchId/staffId;
// riskLevel/fileStatus are unrestricted filters layered on top (they narrow
// within scope, never widen it).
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
    isoDate(asOf), // "collected today" — a new İstanbul day is a new entry
  ].join(':');

const startOfMonth = (d: Date): Date => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));

// §16: "Dashboard aggregates cached in Redis, 60s TTL, invalidated on
// CollectionPosted." Cache key is the full resolved filter set (scope +
// date range), so every distinct view a caller can actually reach gets its
// own 60s slot rather than one shared cache entry racing across filters.
export const getDashboard = async (
  auth: AuthContext,
  filters: DashboardFilterInput,
  now: Date,
): Promise<DashboardKpis> => {
  const scope = resolveScope(auth, filters);
  // İstanbul's calendar day, not the UTC one (a day behind until 03:00 —
  // and on the 1st, a month behind).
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

// Invalidation hook for events/fanout.ts's CollectionPosted handler. A
// fresh payment can move totals for: that file's own branch, an
// unfiltered "ALL branches" view, and (if the file has an assigned staff
// member) that staff member's own scoped view — so all three key shapes are
// cleared. Everything else (riskLevel/fileStatus/date-range variants) is
// left to expire naturally within the 60s TTL rather than tracked
// key-by-key, which would need a secondary index of "which cache keys
// exist" for marginal benefit over a 60s-old dashboard number.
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
