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

// "Today" exactly as the API computes it for allocation (toLocalDate(now)
// in collection.service.ts reads the UTC calendar date) — use this, not
// the browser's local date, wherever a preview must match the server.
export const utcToday = (now: Date = new Date()): LocalDate => ({
  year: now.getUTCFullYear(),
  month: now.getUTCMonth() + 1,
  day: now.getUTCDate(),
});

// The user's own calendar date as an <input type="date"> value — for
// defaults and max= on date fields (a payment "today" in Istanbul at 01:00
// is still today, even though UTC says yesterday).
export const localTodayInput = (now: Date = new Date()): string =>
  `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
