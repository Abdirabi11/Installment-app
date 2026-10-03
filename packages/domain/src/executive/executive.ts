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

// Every calendar day of the month, first to last — the x-axis of the daily
// collections drill-down, so days with no cash still show as zero.
export const daysOfMonth = ({ year, month }: YearMonth): LocalDate[] => {
  const count = daysInMonth(year, month); // throws on a month outside 1..12
  return Array.from({ length: count }, (_, i) => ({ year, month, day: i + 1 }));
};
