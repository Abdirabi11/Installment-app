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

// The instant İstanbul's calendar day "YYYY-MM-DD" begins (00:00 UTC+3).
// For filtering timestamps by the days a user picks: [start(d), start(d+1)).
export const istanbulDayStart = (isoDay: string, plusDays = 0): Date => {
  const [y, m, d] = isoDay.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + plusDays) - ISTANBUL_OFFSET_MS);
};
