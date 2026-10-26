import type { Money } from './money.js';

const MINOR_UNITS_PER_MAJOR = 100n;

// String-based conversion avoids routing bigint minor units through a float
// intermediate for large amounts; Intl.NumberFormat still needs a number,
// so this is only ever used at the presentation boundary, never for comparison.
export const toMajorUnitsString = (m: Money): string => {
  const negative = m.amount < 0n;
  const abs = negative ? -m.amount : m.amount;
  const whole = abs / MINOR_UNITS_PER_MAJOR;
  const fraction = abs % MINOR_UNITS_PER_MAJOR;
  const sign = negative ? '-' : '';
  return `${sign}${whole.toString()}.${fraction.toString().padStart(2, '0')}`;
};

export const format = (m: Money, locale = 'tr-TR'): string =>
  new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: m.currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number(toMajorUnitsString(m)));
