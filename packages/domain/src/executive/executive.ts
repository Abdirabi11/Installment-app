import { daysInMonth, type LocalDate } from '../schedule/localDate.js';

// Pure arithmetic behind the owner / general-manager executive summary.
// Money is bigint minor units throughout; ratios leave as integer basis
// points (10000 = 100%) so no float ever touches an amount.

export const BPS_SCALE = 10_000n;

// part / whole in basis points, floored. null when there is nothing to
// measure against (whole = 0) — a branch with no dues this period has no
// collection rate, not 0% and not 100%.
export const ratioBps = (part: bigint, whole: bigint): number | null => {
  if (part < 0n || whole < 0n) {
    throw new RangeError(`ratioBps: negative input (part=${part}, whole=${whole})`);
  }
  if (whole === 0n) return null;
  return Number((part * BPS_SCALE) / whole);
};

export type PortfolioInput = {
  // Σ ReceivableFile.totalAmount of the active files.
  readonly totalDebt: bigint;
  // Σ (amount − paidAmount) of their active plans' installments, split by
  // whether the installment is overdue.
  readonly notYetDue: bigint;
  readonly overdue: bigint;
};

export type PortfolioSplit = {
  readonly settled: bigint;
  readonly outstanding: bigint;
};

// totalDebt = settled + notYetDue + overdue, exactly. INV-1 (down payment +
// Σ installments = file total, reconciled nightly) guarantees outstanding
// never exceeds totalDebt; if it does, the ledger is broken and the summary
// must not paper over it with a clamped figure (§12: never auto-repair).
export const splitPortfolio = ({ totalDebt, notYetDue, overdue }: PortfolioInput): PortfolioSplit => {
  if (totalDebt < 0n || notYetDue < 0n || overdue < 0n) {
    throw new RangeError('splitPortfolio: negative amount');
  }
  const outstanding = notYetDue + overdue;
  if (outstanding > totalDebt) {
    throw new RangeError(`splitPortfolio: outstanding ${outstanding} exceeds total debt ${totalDebt} (INV-1 violated)`);
  }
  return { settled: totalDebt - outstanding, outstanding };
};

export type BranchPerformance = {
  readonly branchId: string;
  readonly branchName: string;
  // Share of the installments due in the period that has been paid.
  readonly periodCollectionBps: number | null;
  // Share of the open balance that is overdue.
  readonly overdueShareBps: number | null;
};

const compareNullable = (a: number | null, b: number | null, direction: 'asc' | 'desc'): number => {
  if (a === b) return 0;
  if (a === null) return 1; // "no data" always ranks last
  if (b === null) return -1;
  return direction === 'asc' ? a - b : b - a;
};

// Best first: highest period collection rate, then the smaller overdue
// share, then name (Turkish collation), then id — a total order, so the
// ranking never depends on the order rows arrived in.
export const rankBranches = <T extends BranchPerformance>(rows: readonly T[]): (T & { rank: number })[] =>
  [...rows]
    .sort(
      (a, b) =>
        compareNullable(a.periodCollectionBps, b.periodCollectionBps, 'desc') ||
        compareNullable(a.overdueShareBps, b.overdueShareBps, 'asc') ||
        a.branchName.localeCompare(b.branchName, 'tr') ||
        (a.branchId < b.branchId ? -1 : a.branchId > b.branchId ? 1 : 0),
    )
    .map((row, index) => ({ ...row, rank: index + 1 }));

export type YearMonth = { readonly year: number; readonly month: number };

// The `count` calendar months ending with asOf's month, oldest first.
export const trailingMonths = (asOf: LocalDate, count: number): YearMonth[] => {
  if (!Number.isInteger(count) || count < 1) {
    throw new RangeError(`trailingMonths: count must be a positive integer, got ${count}`);
  }
  const months: YearMonth[] = [];
  for (let back = count - 1; back >= 0; back--) {
    const zeroBased = asOf.year * 12 + (asOf.month - 1) - back;
    months.push({ year: Math.floor(zeroBased / 12), month: (zeroBased % 12) + 1 });
  }
  return months;
};

export const yearMonthKey = ({ year, month }: YearMonth): string => `${year}-${String(month).padStart(2, '0')}`;

// The calendar windows behind the dashboard's month outlook chart, from
// asOf ("today", İstanbul): this month from its 1st up to today, and the
// whole of next month. December rolls into January of the next year.
export type MonthOutlookWindow = {
  readonly monthStart: LocalDate;
  readonly today: LocalDate;
  readonly nextMonthStart: LocalDate;
  readonly nextMonthEnd: LocalDate;
};

export const monthOutlookWindow = (asOf: LocalDate): MonthOutlookWindow => {
  const next = asOf.month === 12 ? { year: asOf.year + 1, month: 1 } : { year: asOf.year, month: asOf.month + 1 };
  return {
    monthStart: { year: asOf.year, month: asOf.month, day: 1 },
    today: asOf,
    nextMonthStart: { ...next, day: 1 },
    nextMonthEnd: { ...next, day: daysInMonth(next.year, next.month) },
  };
};

export type PersonnelFigures = {
  readonly staffId: string;
  readonly name: string;
  readonly collectedInPeriod: bigint;
  readonly activeFiles: number;
  readonly overdueFiles: number;
};

export type RankedPersonnel<T extends PersonnelFigures> = T & { overdueRateBps: number | null; rank: number };

// The dashboard leaderboard: most cash collected first, then the smaller
// overdue rate (overdue / active files; null — no files — ranks last),
// then name (Turkish collation), then id — a total order.
export const rankPersonnel = <T extends PersonnelFigures>(rows: readonly T[]): RankedPersonnel<T>[] =>
  rows
    .map((row) => {
      if (!Number.isInteger(row.activeFiles) || !Number.isInteger(row.overdueFiles) || row.overdueFiles > row.activeFiles) {
        throw new RangeError(`rankPersonnel: overdueFiles ${row.overdueFiles} must be a whole number within activeFiles ${row.activeFiles}`);
      }
      return { ...row, overdueRateBps: ratioBps(BigInt(row.overdueFiles), BigInt(row.activeFiles)) };
    })
    .sort(
      (a, b) =>
        (a.collectedInPeriod > b.collectedInPeriod ? -1 : a.collectedInPeriod < b.collectedInPeriod ? 1 : 0) ||
        compareNullable(a.overdueRateBps, b.overdueRateBps, 'asc') ||
        a.name.localeCompare(b.name, 'tr') ||
        (a.staffId < b.staffId ? -1 : a.staffId > b.staffId ? 1 : 0),
    )
    .map((row, index) => ({ ...row, rank: index + 1 }));

// ══════════ Portfolio by Alacak Türü (Tedavi / Ortodonti) ══════════
// The dashboard's type split. Each slice is read in the same SQL pass as
// the portfolio totals, so the slices must add up to them exactly — a
// file of a kind the query does not know (a new ReceivableType) would
// otherwise vanish from the chart while still counting in the totals.
// Like splitPortfolio, a breach throws rather than being smoothed over.
export type TypeSliceInput<T extends string> = {
  readonly type: T;
  readonly activeFileCount: number;
  readonly totalDebt: bigint; // Σ totalAmount of ACTIVE files
  readonly outstanding: bigint; // open balance of their ACTIVE plans
};

export type TypeSlice<T extends string> = TypeSliceInput<T> & {
  readonly outstandingShareBps: number | null; // outstanding / Σ outstanding; null when nothing is open
};

export const splitByReceivableType = <T extends string>(
  slices: readonly TypeSliceInput<T>[],
  totals: { readonly activeFileCount: number; readonly totalDebt: bigint; readonly outstanding: bigint },
): TypeSlice<T>[] => {
  for (const s of slices) {
    if (s.activeFileCount < 0 || s.totalDebt < 0n || s.outstanding < 0n) {
      throw new RangeError(`splitByReceivableType: negative figure for ${s.type}`);
    }
  }
  const files = slices.reduce((acc, s) => acc + s.activeFileCount, 0);
  const debt = slices.reduce((acc, s) => acc + s.totalDebt, 0n);
  const open = slices.reduce((acc, s) => acc + s.outstanding, 0n);
  if (files !== totals.activeFileCount || debt !== totals.totalDebt || open !== totals.outstanding) {
    throw new RangeError(
      `splitByReceivableType: slices (${files} files, ${debt} debt, ${open} open) do not add up to the portfolio (${totals.activeFileCount}, ${totals.totalDebt}, ${totals.outstanding})`,
    );
  }
  return slices.map((s) => ({ ...s, outstandingShareBps: ratioBps(s.outstanding, open) }));
};
