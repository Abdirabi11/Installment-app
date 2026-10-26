import { money, parseCurrency, toMajorUnitsString } from '../money/index.js';

// Turkish number formatting (tr-TR): "." groups thousands, "," is the
// decimal separator, the currency sign follows the amount — 405.700,00 ₺.
// Shared by the web screens and the report files the worker renders, so a
// figure reads the same on screen and on paper.
//
// Money never passes through a float: toMajorUnitsString splits the bigint
// minor units exactly ("405700.00"), Intl groups the whole part as a BigInt
// ("405.700"), and the fraction is appended as it is.

const GROUPED_INTEGER = new Intl.NumberFormat('tr-TR', { useGrouping: true, maximumFractionDigits: 0 });

const CURRENCY_SIGN: Readonly<Record<string, string>> = { TRY: '₺', USD: '$', EUR: '€', GBP: '£' };
export const currencySign = (currency: string): string => CURRENCY_SIGN[currency] ?? currency;

export const formatMinorUnits = (minorUnits: string | bigint, currency: string): string => {
  const value = typeof minorUnits === 'bigint' ? minorUnits : BigInt(minorUnits);
  const negative = value < 0n;
  const major = toMajorUnitsString(money(negative ? -value : value, parseCurrency(currency))); // "405700.00"
  const [whole = '0', fraction] = major.split('.');
  const grouped = GROUPED_INTEGER.format(BigInt(whole));
  return `${negative ? '-' : ''}${grouped}${fraction ? `,${fraction}` : ''} ${currencySign(currency)}`;
};

// Grouped, two decimals, no currency sign — for tables whose header
// carries the unit ("Aktif Borç (₺)"): 405.700,00
export const formatMinorUnitsPlain = (minorUnits: string | bigint): string => formatMinorUnits(minorUnits, 'TRY').replace(/ ₺$/, '');

// Whole units for headline figures (executive summary): 548.600 ₺. Rounded
// half away from zero in bigint — kuruş never pass through a float.
export const formatMinorUnitsWhole = (minorUnits: string | bigint, currency: string): string => {
  const value = typeof minorUnits === 'bigint' ? minorUnits : BigInt(minorUnits);
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const whole = (abs + 50n) / 100n;
  return `${negative && whole > 0n ? '-' : ''}${GROUPED_INTEGER.format(whole)} ${currencySign(currency)}`;
};

// Exact major units with a decimal comma and no grouping — "405700,00",
// "-1500,50" — the form a Turkish-locale spreadsheet reads as a number.
export const minorUnitsToPlainDecimal = (minorUnits: string | bigint): string => {
  const value = typeof minorUnits === 'bigint' ? minorUnits : BigInt(minorUnits);
  const negative = value < 0n;
  const abs = negative ? -value : value;
  return `${negative ? '-' : ''}${abs / 100n},${String(abs % 100n).padStart(2, '0')}`;
};

// Counts: 1.234
export const formatCount = (n: number): string => GROUPED_INTEGER.format(n);

// Ratios shown as percentages — not money, so a number is fine: %85,3
const PERCENT = new Intl.NumberFormat('tr-TR', { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 });
export const formatRatio = (ratio: number): string => PERCENT.format(ratio);

// Plain decimals (e.g. an average score): 42,5
const DECIMAL_1 = new Intl.NumberFormat('tr-TR', { minimumFractionDigits: 0, maximumFractionDigits: 1 });
export const formatDecimal = (n: number): string => DECIMAL_1.format(n);

// Basis points (10000 = 100%) as a percentage: %36,4 — "—" when there is
// nothing to measure (null).
export const formatBps = (bps: number | null): string => (bps === null ? '—' : PERCENT.format(bps / 10_000));

// A report month "2026-10" as "Ekim 2026". Built from the string, not a
// Date, so no time zone can move it into the neighbouring month.
const MONTHS_TR = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'] as const;
export const formatMonthTr = (yearMonth: string): string => {
  const match = /^(\d{4})-(\d{2})$/.exec(yearMonth);
  const name = match ? MONTHS_TR[Number(match[2]) - 1] : undefined;
  return match && name ? `${name} ${match[1]}` : yearMonth;
};

// A calendar date as the İstanbul office reads it: 29.09.2026.
const DATE_TR = new Intl.DateTimeFormat('tr-TR', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Istanbul' });
export const formatDateTr = (date: Date): string => DATE_TR.format(date);

// The İstanbul calendar day of an instant as "YYYY-MM-DD" — the value a date
// input should default to. Never `toISOString().slice(0, 10)`: that is the
// UTC day, which is still yesterday between 00:00 and 03:00 in İstanbul.
const ISO_DAY_ISTANBUL = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Europe/Istanbul' });
export const istanbulIsoDay = (instant: Date): string => ISO_DAY_ISTANBUL.format(instant);
