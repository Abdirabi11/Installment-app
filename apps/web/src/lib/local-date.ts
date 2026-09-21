import type { LocalDate } from '@alacak-takip/domain';

// Every plan/promise date field on the wire is {year, month, day}
// (localDateSchema, packages/shared) — this is the only place that
// bridges that shape to/from the "YYYY-MM-DD" string an
// <input type="date"> actually produces.
export const dateInputToLocalDate = (value: string): LocalDate => {
  const [year, month, day] = value.split('-').map(Number);
  return { year: year ?? 0, month: month ?? 0, day: day ?? 0 };
};

export const localDateToDateInput = (date: LocalDate): string =>
  `${String(date.year).padStart(4, '0')}-${String(date.month).padStart(2, '0')}-${String(date.day).padStart(2, '0')}`;

export const formatLocalDate = (date: LocalDate, locale = 'tr-TR'): string =>
  new Intl.DateTimeFormat(locale, { year: 'numeric', month: '2-digit', day: '2-digit' }).format(
    new Date(Date.UTC(date.year, date.month - 1, date.day)),
  );
