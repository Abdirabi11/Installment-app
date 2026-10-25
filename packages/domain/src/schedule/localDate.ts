


export type LocalDate = { readonly year: number; readonly month: number; readonly day: number };

export const isLeapYear = (year: number): boolean => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

const DAYS_IN_MONTH: readonly number[] = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

export const daysInMonth = (year: number, month: number): number => {
  if (month === 2 && isLeapYear(year)) {
    return 29;
  }
  const days = DAYS_IN_MONTH[month - 1];
  if (days === undefined) {
    throw new Error(`Invalid month: ${month}`);
  }
  return days;
};

const normalizeYearMonth = (year: number, month: number): { year: number; month: number } => {
  const zeroBasedMonth = month - 1;
  const yearOffset = Math.floor(zeroBasedMonth / 12);
  const normalizedMonth = ((zeroBasedMonth % 12) + 12) % 12;
  return { year: year + yearOffset, month: normalizedMonth + 1 };
};






export const addMonthsWithAnchor = (base: LocalDate, monthsToAdd: number, anchorDay: number): LocalDate => {
  const { year, month } = normalizeYearMonth(base.year, base.month + monthsToAdd);
  const day = Math.min(anchorDay, daysInMonth(year, month));
  return { year, month, day };
};



const toEpochDay = (date: LocalDate): number => Date.UTC(date.year, date.month - 1, date.day) / 86_400_000;

export const addDays = (base: LocalDate, days: number): LocalDate => {
  const epochDay = toEpochDay(base) + days;
  const d = new Date(epochDay * 86_400_000);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
};

export const compareLocalDate = (a: LocalDate, b: LocalDate): -1 | 0 | 1 => {
  if (a.year !== b.year) return a.year < b.year ? -1 : 1;
  if (a.month !== b.month) return a.month < b.month ? -1 : 1;
  if (a.day !== b.day) return a.day < b.day ? -1 : 1;
  return 0;
};
