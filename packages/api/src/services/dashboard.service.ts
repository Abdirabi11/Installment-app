import { ratioBps } from '@alacak-takip/domain';
import { AT_RISK_FROM_CLASS, type DashboardFilterInput, type DashboardKpiFigures, type DashboardKpis } from '@alacak-takip/shared';

import { redis } from '../redis.js';
import { type DashboardKpiFilters, type DashboardKpiRaw, getDashboardKpis } from '../repositories/sql/reports.repository.js';
import type { AuthContext } from '../security/authContext.js';
import { resolveBranchStaffScope } from '../security/scope.js';
import { istanbulDbDate } from './localDate.util.js';
import { readAgingClasses } from './settings.service.js';

const CACHE_TTL_SECONDS = 60;
const CACHE_KEY_PREFIX = 'dashboard:v1';
// Bumped with the payload shape (v2: §4 KPIs per Alacak Türü, byType) so an
// entry cached in the old shape is never served. Stays under the
// dashboard:v1:<branch>:… prefix the invalidation patterns match.
const SHAPE = 'kpi-v3';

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
    ...(filters.receivableType !== undefined ? { receivableType: filters.receivableType } : {}),
  };
};

const toFigures = (r: DashboardKpiRaw): DashboardKpiFigures => ({
  totalFileCount: r.totalFileCount,
  activeFileCount: r.activeFileCount,
  overdueFileCount: r.overdueFileCount,
  overdueCustomerCount: r.overdueCustomerCount,
  totalOutstandingBalance: r.totalOutstandingBalance.toString(),
  notYetDueAmount: r.notYetDueAmount.toString(),
  totalOverdueAmount: r.totalOverdueAmount.toString(),
  totalCollectedToday: r.totalCollectedToday.toString(),
  totalCollectedInPeriod: r.totalCollectedInPeriod.toString(),
  dueInPeriod: r.dueInPeriod.toString(),
  paidOfDueInPeriod: r.paidOfDueInPeriod.toString(),
  // Tahsilat Oranı: paid of what fell due in the period; null when nothing did.
  collectionRateBps: ratioBps(r.paidOfDueInPeriod, r.dueInPeriod),
  openTaskCount: r.openTaskCount,
  pendingPromiseCount: r.pendingPromiseCount,
  brokenPromiseCount: r.brokenPromiseCount,
  todayPromiseCount: r.todayPromiseCount,
  dueTodayAmount: r.dueTodayAmount.toString(),
  legalFollowUpAmount: r.legalFollowUpAmount.toString(),
  atRiskAmount: r.atRiskAmount.toString(),
  highRiskCustomerCount: r.highRiskCustomerCount,
  averageRiskScore: r.averageRiskScore,
});

const isoDate = (d: Date): string => d.toISOString().slice(0, 10);

const cacheKey = (scope: DashboardKpiFilters, dateFrom: Date, dateTo: Date, asOf: Date): string =>
  [
    CACHE_KEY_PREFIX,
    scope.branchId ?? 'ALL',
    SHAPE,
    scope.staffId ?? 'ALL',
    scope.riskLevel ?? 'ALL',
    scope.fileStatus ?? 'ALL',
    `type-${scope.receivableType ?? 'ALL'}`,
    `risk-${scope.atRiskFromDays ?? 'D'}`,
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
  // §4 Risk Altındaki Alacak starts at the §20 "Yüksek Risk" class (Sistem Ayarları).
  const riskClass = (await readAgingClasses()).find((c) => c.code === AT_RISK_FROM_CLASS);
  const scope = { ...resolveScope(auth, filters), ...(riskClass ? { atRiskFromDays: riskClass.minDays } : {}) };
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

  const raw = await getDashboardKpis(today, dateFrom, dateTo, scope);
  const kpis: DashboardKpis = {
    ...toFigures(raw.combined),
    receivableType: scope.receivableType ?? null,
    byType: { TEDAVI: toFigures(raw.byType.TEDAVI), ORTODONTI: toFigures(raw.byType.ORTODONTI) },
  };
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
