import {
  monthOutlookWindow,
  rankBranches,
  rankPersonnel,
  ratioBps,
  splitByReceivableType,
  splitPortfolio,
  trailingMonths,
  yearMonthKey,
  type LocalDate,
} from '@alacak-takip/domain';
import type { ExecutiveFigures, ExecutiveSummary, ExecutiveSummaryQueryInput } from '@alacak-takip/shared';
import { Role } from '@prisma/client';

import { redis } from '../redis.js';
import {
  getExecutiveFigures,
  getMonthOutlook,
  getMonthlyTrend,
  getPersonnelPerformance,
  type ExecutiveRow,
  type ExecutiveScope,
} from '../repositories/sql/reports.repository.js';
import type { AuthContext } from '../security/authContext.js';
import { ForbiddenError } from '../security/errors.js';
import { istanbulDate, toLocalDate } from './localDate.util.js';

// Who may see the summary, and of what (§13.1): GENERAL_MANAGER and
// ACCOUNTING every branch; a BRANCH_MANAGER only their own branch — every
// figure, the trend and the personnel list are computed over it alone, so
// no other branch's data is ever read for them. The scope comes from the
// token, never from the request. Agents and SYSTEM_ADMIN are refused.
const resolveExecutiveScope = (auth: AuthContext): ExecutiveScope => {
  switch (auth.role) {
    case Role.GENERAL_MANAGER:
    case Role.ACCOUNTING:
      return {};
    case Role.BRANCH_MANAGER:
      if (!auth.branchId) {
        throw new ForbiddenError('Branch manager has no assigned branch');
      }
      return { branchId: auth.branchId };
    default:
      throw new ForbiddenError('The executive summary is for GENERAL_MANAGER, ACCOUNTING and BRANCH_MANAGER only');
  }
};

const TREND_MONTHS = 6;

// Keyed by scope — dashboard:v1:<branchId|ALL>:executive:… — so a branch
// manager's summary and the all-branches one never share an entry, and
// invalidateDashboardCache's per-branch and "ALL" patterns clear both on
// CollectionPosted; same 60s TTL. The version segment changes with the
// payload shape (v3: scopeBranchId, personnelPerformance; v4:
// monthOutlook; v5: receivableTypeSplit) so an entry cached in an older
// shape is never served to the new client.
const CACHE_TTL_SECONDS = 60;
const cacheKey = (scope: ExecutiveScope, asOf: string, dateFrom: string, dateTo: string): string =>
  `dashboard:v1:${scope.branchId ?? 'ALL'}:executive:v5:${asOf}:${dateFrom}:${dateTo}`;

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
  const scope = resolveExecutiveScope(auth);

  const today = istanbulDate(now);
  const asOf = iso(today);
  const dateFrom = query.dateFrom ? iso(toLocalDate(query.dateFrom)) : iso({ ...today, day: 1 });
  const dateTo = query.dateTo ? iso(toLocalDate(query.dateTo)) : asOf;

  const key = cacheKey(scope, asOf, dateFrom, dateTo);
  const cached = await redis.get(key);
  if (cached) {
    return JSON.parse(cached) as ExecutiveSummary;
  }

  const months = trailingMonths(today, TREND_MONTHS);
  const [firstMonth] = months;
  const trendFrom = iso({ year: firstMonth?.year ?? today.year, month: firstMonth?.month ?? today.month, day: 1 });

  const outlookWindow = monthOutlookWindow(today);

  const [rows, monthly, personnel, outlook] = await Promise.all([
    getExecutiveFigures(dateFrom, dateTo, asOf, scope),
    getMonthlyTrend(trendFrom, asOf, scope),
    getPersonnelPerformance(dateFrom, dateTo, scope),
    getMonthOutlook(iso(outlookWindow.monthStart), asOf, iso(outlookWindow.nextMonthStart), iso(outlookWindow.nextMonthEnd), scope),
  ]);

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
    scopeBranchId: scope.branchId ?? null,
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
    personnelPerformance: rankPersonnel(personnel).map((p) => ({
      staffId: p.staffId,
      name: p.name,
      rank: p.rank,
      collectedInPeriod: p.collectedInPeriod.toString(),
      activeFiles: p.activeFiles,
      overdueFiles: p.overdueFiles,
      overdueRateBps: p.overdueRateBps,
    })),
    monthOutlook: {
      month: yearMonthKey(outlookWindow.monthStart),
      nextMonth: yearMonthKey(outlookWindow.nextMonthStart),
      collectedThisMonth: outlook.collectedThisMonth.toString(),
      missedThisMonth: outlook.missedThisMonth.toString(),
      expectedNextMonth: outlook.expectedNextMonth.toString(),
    },
    // Same snapshot and scope as `total`; throws if the slices do not add
    // up to it (a ReceivableType the query does not split on).
    receivableTypeSplit: splitByReceivableType(totalRow.byType, {
      activeFileCount: totalRow.activeFileCount,
      totalDebt: totalRow.totalDebt,
      outstanding: totalRow.notYetDue + totalRow.overdue,
    }).map((t) => ({
      type: t.type,
      activeFileCount: t.activeFileCount,
      totalDebt: t.totalDebt.toString(),
      outstanding: t.outstanding.toString(),
      outstandingShareBps: t.outstandingShareBps,
    })),
  };

  await redis.set(key, JSON.stringify(summary), 'EX', CACHE_TTL_SECONDS);
  return summary;
};
