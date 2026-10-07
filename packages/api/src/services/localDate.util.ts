import type { LocalDate } from '@alacak-takip/domain';

// Prisma reads/writes @db.Date columns as JS Date objects at UTC midnight;
// the domain layer works in the timezone-free LocalDate value type — §4.2.
export const toLocalDate = (d: Date): LocalDate => ({
  year: d.getUTCFullYear(),
  month: d.getUTCMonth() + 1,
  day: d.getUTCDate(),
});

// The calendar date in İstanbul (UTC+3 all year — Türkiye has no DST since
// 2016). For "is this in the future?" questions a user asks in local time:
// between 00:00 and 03:00 the UTC date is still yesterday.
const ISTANBUL_OFFSET_MS = 3 * 60 * 60 * 1000;
export const istanbulDate = (instant: Date): LocalDate => toLocalDate(new Date(instant.getTime() + ISTANBUL_OFFSET_MS));

export const localDateToJsDate = (d: LocalDate): Date => new Date(Date.UTC(d.year, d.month - 1, d.day));

// The İstanbul calendar day of `instant` in the form Prisma uses for
// @db.Date (UTC midnight) — "today" as a SQL parameter (`${asOf}::date`)
// instead of CURRENT_DATE, which follows the database session's time zone.
export const istanbulDbDate = (instant: Date): Date => localDateToJsDate(istanbulDate(instant));

// The instant İstanbul's calendar day "YYYY-MM-DD" begins (00:00 UTC+3).
// For filtering timestamps by the days a user picks: [start(d), start(d+1)).
export const istanbulDayStart = (isoDay: string, plusDays = 0): Date => {
  const [y, m, d] = isoDay.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + plusDays) - ISTANBUL_OFFSET_MS);
};

type DayRange = { dateFrom?: string | undefined; dateTo?: string | undefined };

// List filters on a timestamp column (createdAt, openedAt): whole İstanbul
// days, [start(dateFrom), start(dateTo + 1)). undefined when no bound is set.
export const instantDayRange = ({ dateFrom, dateTo }: DayRange): { gte?: Date; lt?: Date } | undefined => {
  if (!dateFrom && !dateTo) return undefined;
  return {
    ...(dateFrom ? { gte: istanbulDayStart(dateFrom) } : {}),
    ...(dateTo ? { lt: istanbulDayStart(dateTo, 1) } : {}),
  };
};

// List filters on a @db.Date column (paidAt, dueDate, promisedAt): those
// hold the calendar day at UTC midnight, so the bounds are the days
// themselves, inclusive — no İstanbul offset, which would pull in the
// previous day.
export const calendarDayRange = ({ dateFrom, dateTo }: DayRange): { gte?: Date; lte?: Date } | undefined => {
  if (!dateFrom && !dateTo) return undefined;
  return {
    ...(dateFrom ? { gte: new Date(`${dateFrom}T00:00:00.000Z`) } : {}),
    ...(dateTo ? { lte: new Date(`${dateTo}T00:00:00.000Z`) } : {}),
  };
};
