import type { Currency } from './currency.js';

// numeric(18,2) in Postgres, bigint minor units (kuruş) in application code.
// Never float, never JS number. Comparison is exact integer equality — no epsilon.
export type Money = { readonly amount: bigint; readonly currency: Currency };

export class CurrencyMismatchError extends Error {
  constructor(a: Currency, b: Currency) {
    super(`Currency mismatch: ${a} !== ${b}`);
    this.name = 'CurrencyMismatchError';
  }
}

const assertSame = (a: Money, b: Money): void => {
  if (a.currency !== b.currency) {
    throw new CurrencyMismatchError(a.currency, b.currency);
  }
};

export const money = (amount: bigint, currency: Currency): Money => ({ amount, currency });

export const zero = (currency: Currency): Money => money(0n, currency);

export const add = (a: Money, b: Money): Money => {
  assertSame(a, b);
  return { amount: a.amount + b.amount, currency: a.currency };
};

export const subtract = (a: Money, b: Money): Money => {
  assertSame(a, b);
  return { amount: a.amount - b.amount, currency: a.currency };
};

export const negate = (a: Money): Money => ({ amount: -a.amount, currency: a.currency });

export const eq = (a: Money, b: Money): boolean => a.currency === b.currency && a.amount === b.amount;

export const isZero = (a: Money): boolean => a.amount === 0n;

export const isPositive = (a: Money): boolean => a.amount > 0n;

export const isNegative = (a: Money): boolean => a.amount < 0n;

export const compare = (a: Money, b: Money): -1 | 0 | 1 => {
  assertSame(a, b);
  if (a.amount < b.amount) return -1;
  if (a.amount > b.amount) return 1;
  return 0;
};

export const sum = (currency: Currency, amounts: readonly Money[]): Money =>
  amounts.reduce((acc, m) => add(acc, m), zero(currency));
