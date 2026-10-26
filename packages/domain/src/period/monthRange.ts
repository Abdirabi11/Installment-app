import { err, ok, type Result } from '../result.js';
import { compareLocalDate, daysInMonth, type LocalDate } from '../schedule/localDate.js';

// Aylık Özet — a monthly report always covers whole calendar months: a
// range "10 May – 15 Oct" means May through October in full, never a
// partial first or last month whose figures would read as a slow month.
export type WholeMonthRange = {
  readonly start: LocalDate; // first day of the first month
  readonly end: LocalDate; // last day of the last month
  readonly months: number;
};

export type WholeMonthRangeError = 'RANGE_INVERTED' | 'RANGE_TOO_LONG';

export const wholeMonthRange = (from: LocalDate, to: LocalDate, maxMonths: number): Result<WholeMonthRange, WholeMonthRangeError> => {
  if (compareLocalDate(from, to) > 0) return err('RANGE_INVERTED');
  const months = (to.year - from.year) * 12 + (to.month - from.month) + 1;
  if (months > maxMonths) return err('RANGE_TOO_LONG');
  return ok({
    start: { year: from.year, month: from.month, day: 1 },
    end: { year: to.year, month: to.month, day: daysInMonth(to.year, to.month) },
    months,
  });
};
