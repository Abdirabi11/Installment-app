import { daysInMonth, type LocalDate } from '../schedule/localDate.js';





export const BPS_SCALE = 10_000n;




export const ratioBps = (part: bigint, whole: bigint): number | null => {
  if (part < 0n || whole < 0n) {
    throw new RangeError(`ratioBps: negative input (part=${part}, whole=${whole})`);
  }
  if (whole === 0n) return null;
  return Number((part * BPS_SCALE) / whole);
};

export type PortfolioInput = {
  
  readonly totalDebt: bigint;
  
  
  readonly notYetDue: bigint;
  readonly overdue: bigint;
};

export type PortfolioSplit = {
  readonly settled: bigint;
  readonly outstanding: bigint;
};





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
  
  readonly periodCollectionBps: number | null;
  
  readonly overdueShareBps: number | null;
};

const compareNullable = (a: number | null, b: number | null, direction: 'asc' | 'desc'): number => {
  if (a === b) return 0;
  if (a === null) return 1; 
  if (b === null) return -1;
  return direction === 'asc' ? a - b : b - a;
};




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







export type TypeSliceInput<T extends string> = {
  readonly type: T;
  readonly activeFileCount: number;
  readonly totalDebt: bigint; 
  readonly outstanding: bigint; 
};

export type TypeSlice<T extends string> = TypeSliceInput<T> & {
  readonly outstandingShareBps: number | null; 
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
