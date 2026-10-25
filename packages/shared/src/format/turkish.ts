import { money, parseCurrency, toMajorUnitsString } from '../money/index.js';










const GROUPED_INTEGER = new Intl.NumberFormat('tr-TR', { useGrouping: true, maximumFractionDigits: 0 });

const CURRENCY_SIGN: Readonly<Record<string, string>> = { TRY: '₺', USD: '$', EUR: '€', GBP: '£' };
export const currencySign = (currency: string): string => CURRENCY_SIGN[currency] ?? currency;

export const formatMinorUnits = (minorUnits: string | bigint, currency: string): string => {
  const value = typeof minorUnits === 'bigint' ? minorUnits : BigInt(minorUnits);
  const negative = value < 0n;
  const major = toMajorUnitsString(money(negative ? -value : value, parseCurrency(currency))); 
  const [whole = '0', fraction] = major.split('.');
  const grouped = GROUPED_INTEGER.format(BigInt(whole));
  return `${negative ? '-' : ''}${grouped}${fraction ? `,${fraction}` : ''} ${currencySign(currency)}`;
};



export const formatMinorUnitsPlain = (minorUnits: string | bigint): string => formatMinorUnits(minorUnits, 'TRY').replace(/ ₺$/, '');



export const formatMinorUnitsWhole = (minorUnits: string | bigint, currency: string): string => {
  const value = typeof minorUnits === 'bigint' ? minorUnits : BigInt(minorUnits);
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const whole = (abs + 50n) / 100n;
  return `${negative && whole > 0n ? '-' : ''}${GROUPED_INTEGER.format(whole)} ${currencySign(currency)}`;
};



export const minorUnitsToPlainDecimal = (minorUnits: string | bigint): string => {
  const value = typeof minorUnits === 'bigint' ? minorUnits : BigInt(minorUnits);
  const negative = value < 0n;
  const abs = negative ? -value : value;
  return `${negative ? '-' : ''}${abs / 100n},${String(abs % 100n).padStart(2, '0')}`;
};


export const formatCount = (n: number): string => GROUPED_INTEGER.format(n);


const PERCENT = new Intl.NumberFormat('tr-TR', { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 });
export const formatRatio = (ratio: number): string => PERCENT.format(ratio);


const DECIMAL_1 = new Intl.NumberFormat('tr-TR', { minimumFractionDigits: 0, maximumFractionDigits: 1 });
export const formatDecimal = (n: number): string => DECIMAL_1.format(n);



export const formatBps = (bps: number | null): string => (bps === null ? '—' : PERCENT.format(bps / 10_000));



const MONTHS_TR = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'] as const;
export const formatMonthTr = (yearMonth: string): string => {
  const match = /^(\d{4})-(\d{2})$/.exec(yearMonth);
  const name = match ? MONTHS_TR[Number(match[2]) - 1] : undefined;
  return match && name ? `${name} ${match[1]}` : yearMonth;
};


const DATE_TR = new Intl.DateTimeFormat('tr-TR', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Istanbul' });
export const formatDateTr = (date: Date): string => DATE_TR.format(date);




const ISO_DAY_ISTANBUL = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Europe/Istanbul' });
export const istanbulIsoDay = (instant: Date): string => ISO_DAY_ISTANBUL.format(instant);
