import { err, ok, type Result } from '../result.js';
import { compareLocalDate, daysInMonth, type LocalDate } from '../schedule/localDate.js';




export type WholeMonthRange = {
  readonly start: LocalDate; 
  readonly end: LocalDate; 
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
