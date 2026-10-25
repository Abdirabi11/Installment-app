import type { LocalDate } from '@alacak-takip/domain';



export const toLocalDate = (d: Date): LocalDate => ({
  year: d.getUTCFullYear(),
  month: d.getUTCMonth() + 1,
  day: d.getUTCDate(),
});




const ISTANBUL_OFFSET_MS = 3 * 60 * 60 * 1000;
export const istanbulDate = (instant: Date): LocalDate => toLocalDate(new Date(instant.getTime() + ISTANBUL_OFFSET_MS));

export const localDateToJsDate = (d: LocalDate): Date => new Date(Date.UTC(d.year, d.month - 1, d.day));




export const istanbulDbDate = (instant: Date): Date => localDateToJsDate(istanbulDate(instant));



export const istanbulDayStart = (isoDay: string, plusDays = 0): Date => {
  const [y, m, d] = isoDay.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + plusDays) - ISTANBUL_OFFSET_MS);
};

type DayRange = { dateFrom?: string | undefined; dateTo?: string | undefined };



export const instantDayRange = ({ dateFrom, dateTo }: DayRange): { gte?: Date; lt?: Date } | undefined => {
  if (!dateFrom && !dateTo) return undefined;
  return {
    ...(dateFrom ? { gte: istanbulDayStart(dateFrom) } : {}),
    ...(dateTo ? { lt: istanbulDayStart(dateTo, 1) } : {}),
  };
};





export const calendarDayRange = ({ dateFrom, dateTo }: DayRange): { gte?: Date; lte?: Date } | undefined => {
  if (!dateFrom && !dateTo) return undefined;
  return {
    ...(dateFrom ? { gte: new Date(`${dateFrom}T00:00:00.000Z`) } : {}),
    ...(dateTo ? { lte: new Date(`${dateTo}T00:00:00.000Z`) } : {}),
  };
};
