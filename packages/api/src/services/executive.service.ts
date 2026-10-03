import {
  daysOfMonth,
  rankBranches,
  ratioBps,
  splitPortfolio,
  trailingMonths,
  yearMonthKey,
  type LocalDate,
} from '@alacak-takip/domain';
import type {
  ExecutiveDailyCollections,
  ExecutiveDailyCollectionsQueryInput,
  ExecutiveFigures,
  ExecutiveSummary,
  ExecutiveSummaryQueryInput,
} from '@alacak-takip/shared';
import { Role } from '@prisma/client';

import { redis } from '../redis.js';
import { getDailyCollections, getExecutiveFigures, getMonthlyCollections, type ExecutiveRow } from '../repositories/sql/reports.repository.js';
import type { AuthContext } from '../security/authContext.js';
import { ForbiddenError } from '../security/errors.js';
import { toLocalDate } from './localDate.util.js';

// The owner / general-manager summary covers every branch, so it is only
// for the roles whose data scope is every branch (§13.1): GENERAL_MANAGER
// and ACCOUNTING. A branch manager comparing their branch with others
// would be reading data outside their scope.
const EXECUTIVE_ROLES: ReadonlySet<Role> = new Set([Role.GENERAL_MANAGER, Role.ACCOUNTING]);

const TREND_MONTHS = 6;

// Under dashboard:v1:ALL:* so invalidateDashboardCache's "every
// all-branches view" pattern clears it on CollectionPosted, same 60s TTL.
const CACHE_TTL_SECONDS = 60;
const cacheKey = (asOf: string, dateFrom: string, dateTo: string): string => `dashboard:v1:ALL:executive:${asOf}:${dateFrom}:${dateTo}`;
const dailyCacheKey = (asOf: string, month: string): string => `dashboard:v1:ALL:executive-daily:${asOf}:${month}`;

const iso = (d: LocalDate): string =>
  `${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`;

const toFigures = (row: ExecutiveRow): ExecutiveFigures => {
  const { settled, outstanding } = splitPortfolio({ totalDebt: row.totalDebt, notYetDue: row.notYetDue, overdue: row.overdue });
  const b = row.overdueByBucket;
  return {
    branchId: row.branchId,
    branchName: row.branchName,
    activeFileCount: row.activeFileCount,
    overdueFileCount: row.overdueFileCount,
    totalDebt: row.totalDebt.toString(),
    settled: settled.toString(),
    notYetDue: row.notYetDue.toString(),
    overdue: row.overdue.toString(),
    overdueByBucket: {
      EARLY: b.EARLY.toString(),
      FOLLOW_UP: b.FOLLOW_UP.toString(),
      SERIOUS: b.SERIOUS.toString(),
      CRITICAL: b.CRITICAL.toString(),
      LEGAL_CANDIDATE: b.LEGAL_CANDIDATE.toString(),
    },
    collectedInPeriod: row.collectedInPeriod.toString(),
    dueInPeriod: row.dueInPeriod.toString(),
    paidOfDueInPeriod: row.paidOfDueInPeriod.toString(),
    settledBps: ratioBps(settled, row.totalDebt),
    overdueShareBps: ratioBps(row.overdue, outstanding),
    periodCollectionBps: ratioBps(row.paidOfDueInPeriod, row.dueInPeriod),
  };
};

const requireExecutive = (auth: AuthContext): void => {
  if (!EXECUTIVE_ROLES.has(auth.role)) {
    throw new ForbiddenError('The executive summary covers every branch — GENERAL_MANAGER or ACCOUNTING only');
  }
};

export const getExecutiveSummary = async (auth: AuthContext, query: ExecutiveSummaryQueryInput, now: Date): Promise<ExecutiveSummary> => {
  requireExecutive(auth);

  const today = toLocalDate(now);
  const asOf = iso(today);
  const dateFrom = query.dateFrom ? iso(toLocalDate(query.dateFrom)) : iso({ ...today, day: 1 });
  const dateTo = query.dateTo ? iso(toLocalDate(query.dateTo)) : asOf;

  const key = cacheKey(asOf, dateFrom, dateTo);
  const cached = await redis.get(key);
  if (cached) {
    return JSON.parse(cached) as ExecutiveSummary;
  }

  const months = trailingMonths(today, TREND_MONTHS);
  const [firstMonth] = months;
  const trendFrom = iso({ year: firstMonth?.year ?? today.year, month: firstMonth?.month ?? today.month, day: 1 });

  const [rows, monthly] = await Promise.all([getExecutiveFigures(dateFrom, dateTo, asOf), getMonthlyCollections(trendFrom, asOf)]);

  const totalRow = rows.find((r) => r.branchId === null);
  if (!totalRow) {
    // GROUPING SETS (…, ()) always yields the grand-total row.
    throw new Error('executive summary: grand-total row missing');
  }
  const total = toFigures(totalRow);
  const branches = rankBranches(
    rows
      .filter((r): r is ExecutiveRow & { branchId: string; branchName: string } => r.branchId !== null && r.branchName !== null)
      .map((r) => {
        const f = toFigures(r);
        return { ...f, branchId: r.branchId, branchName: r.branchName };
      }),
  );

  const byMonth = new Map(monthly.map((m) => [m.month, m.amount]));
  const u = totalRow.upcoming;

  const summary: ExecutiveSummary = {
    asOf,
    dateFrom,
    dateTo,
    total,
    branches,
    upcoming: {
      due0To30: u.due0To30.toString(),
      due31To60: u.due31To60.toString(),
      due61To90: u.due61To90.toString(),
      due90Plus: u.due90Plus.toString(),
    },
    monthlyCollections: months.map((ym) => {
      const month = yearMonthKey(ym);
      return { month, amount: (byMonth.get(month) ?? 0n).toString() };
    }),
  };

  await redis.set(key, JSON.stringify(summary), 'EX', CACHE_TTL_SECONDS);
  return summary;
};

// One month of the six-month trend, day by day — the drill-down behind a
// bar of the collections chart. Same figure as monthlyCollections (cash
// by "paidAt", cancelled excluded), so the days always add up to the bar.
export const getExecutiveDailyCollections = async (
  auth: AuthContext,
  query: ExecutiveDailyCollectionsQueryInput,
  now: Date,
): Promise<ExecutiveDailyCollections> => {
  requireExecutive(auth);

  const asOf = iso(toLocalDate(now));
  const key = dailyCacheKey(asOf, query.month);
  const cached = await redis.get(key);
  if (cached) {
    return JSON.parse(cached) as ExecutiveDailyCollections;
  }

  const [year = 0, month = 0] = query.month.split('-').map(Number);
  const days = daysOfMonth({ year, month }).map(iso);
  const [first = `${query.month}-01`] = days;
  const last = days.at(-1) ?? first;

  const byDay = new Map((await getDailyCollections(first, last)).map((r) => [r.date, r]));
  let total = 0n;
  const result: ExecutiveDailyCollections = {
    month: query.month,
    asOf,
    total: '0',
    days: days.map((date) => {
      const row = byDay.get(date);
      total += row?.amount ?? 0n;
      return { date, amount: (row?.amount ?? 0n).toString(), count: row?.count ?? 0 };
    }),
  };
  result.total = total.toString();

  await redis.set(key, JSON.stringify(result), 'EX', CACHE_TTL_SECONDS);
  return result;
};
