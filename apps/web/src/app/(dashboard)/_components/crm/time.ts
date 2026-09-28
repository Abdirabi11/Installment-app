// Turkish relative time and day grouping for the CRM screens.
const rtf = new Intl.RelativeTimeFormat('tr-TR', { numeric: 'auto' });

export const relativeTime = (iso: string, now: Date = new Date()): string => {
  const diffSec = Math.round((new Date(iso).getTime() - now.getTime()) / 1000);
  const abs = Math.abs(diffSec);
  if (abs < 60) return 'az önce';
  if (abs < 3600) return rtf.format(Math.round(diffSec / 60), 'minute');
  if (abs < 86_400) return rtf.format(Math.round(diffSec / 3600), 'hour');
  if (abs < 30 * 86_400) return rtf.format(Math.round(diffSec / 86_400), 'day');
  if (abs < 365 * 86_400) return rtf.format(Math.round(diffSec / (30 * 86_400)), 'month');
  return rtf.format(Math.round(diffSec / (365 * 86_400)), 'year');
};

export const dateTimeLabel = (iso: string): string =>
  new Date(iso).toLocaleString('tr-TR', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });

export const timeLabel = (iso: string): string => new Date(iso).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });

const startOfDay = (d: Date): number => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

// "Bugün", "Dün", or "12 Eylül 2026, Cumartesi" — in the user's own day.
export const dayLabel = (iso: string, now: Date = new Date()): string => {
  const days = Math.round((startOfDay(now) - startOfDay(new Date(iso))) / 86_400_000);
  if (days === 0) return 'Bugün';
  if (days === 1) return 'Dün';
  return new Date(iso).toLocaleDateString('tr-TR', { day: 'numeric', month: 'long', year: 'numeric', weekday: 'long' });
};

export const dayKey = (iso: string): string => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
};

// Whole days from today (user's calendar) to a DATE-only value (UTC midnight
// from the API): negative = in the past.
export const daysUntil = (dateOnlyIso: string, now: Date = new Date()): number => {
  const [y, m, d] = dateOnlyIso.slice(0, 10).split('-').map(Number);
  const target = new Date(y ?? 0, (m ?? 1) - 1, d ?? 1).getTime();
  return Math.round((target - startOfDay(now)) / 86_400_000);
};

export const dueLabel = (days: number): string =>
  days === 0 ? 'Bugün' : days === 1 ? 'Yarın' : days === -1 ? 'Dün' : days > 0 ? `${days} gün sonra` : `${-days} gün geçti`;

export const localDateInput = (offsetDays = 0, now: Date = new Date()): string => {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offsetDays);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export const endOfMonthInput = (now: Date = new Date()): string => {
  const d = new Date(now.getFullYear(), now.getMonth() + 1, 0);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
