import {
  rankBranches,
  ratioBps,
  splitPortfolio,
  trailingMonths,
  yearMonthKey,
  type LocalDate,
} from '@alacak-takip/domain';
import type { ExecutiveFigures, ExecutiveSummary, ExecutiveSummaryQueryInput } from '@alacak-takip/shared';
import { Role } from '@prisma/client';

import { redis } from '../redis.js';
import { getExecutiveFigures, getMonthlyTrend, type ExecutiveRow } from '../repositories/sql/reports.repository.js';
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
// v2: monthlyCollections gained dueInMonth / paidOfDueInMonth — a new key so
// a payload cached in the old shape is never served to the new client.
const CACHE_TTL_SECONDS = 60;
const cacheKey = (asOf: string, dateFrom: string, dateTo: string): string => `dashboard:v1:ALL:executive:v2:${asOf}:${dateFrom}:${dateTo}`;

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

export const getExecutiveSummary = async (auth: AuthContext, query: ExecutiveSummaryQueryInput, now: Date): Promise<ExecutiveSummary> => {
  if (!EXECUTIVE_ROLES.has(auth.role)) {
    throw new ForbiddenError('The executive summary covers every branch — GENERAL_MANAGER or ACCOUNTING only');
  }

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

  const [rows, monthly] = await Promise.all([getExecutiveFigures(dateFrom, dateTo, asOf), getMonthlyTrend(trendFrom, asOf)]);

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

  const byMonth = new Map(monthly.map((m) => [m.month, m]));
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
      const m = byMonth.get(month);
      return {
        month,
        amount: (m?.amount ?? 0n).toString(),
        dueInMonth: (m?.dueInMonth ?? 0n).toString(),
        paidOfDueInMonth: (m?.paidOfDueInMonth ?? 0n).toString(),
      };
    }),
  };

  await redis.set(key, JSON.stringify(summary), 'EX', CACHE_TTL_SECONDS);
  return summary;
};
