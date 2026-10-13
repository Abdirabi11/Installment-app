import type { FrontDeskWindowInput } from '@alacak-takip/shared';

import { addDays, type LocalDate } from '../schedule/localDate.js';

// Banko Ekranı — the calendar days a front-desk list covers, from the
// İstanbul "today" the caller injects. Expected collections look ahead
// (today … today + 6), collected ones look back (today − 6 … today); TODAY
// is just today either way. Inclusive on both ends.
export type DayWindow = { readonly from: LocalDate; readonly to: LocalDate };

const WEEK_DAYS = 7;

export const frontDeskWindow = (today: LocalDate, window: FrontDeskWindowInput, direction: 'AHEAD' | 'BEHIND'): DayWindow => {
  if (window === 'TODAY') return { from: today, to: today };
  return direction === 'AHEAD' ? { from: today, to: addDays(today, WEEK_DAYS - 1) } : { from: addDays(today, -(WEEK_DAYS - 1)), to: today };
};
