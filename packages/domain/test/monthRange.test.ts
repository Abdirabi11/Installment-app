import { describe, expect, it } from 'vitest';

import { wholeMonthRange } from '../src/period/monthRange.js';

const d = (year: number, month: number, day: number) => ({ year, month, day });

describe('wholeMonthRange', () => {
  it('widens a mid-month range to whole months', () => {
    expect(wholeMonthRange(d(2026, 5, 10), d(2026, 10, 15), 36)).toEqual({
      ok: true,
      value: { start: d(2026, 5, 1), end: d(2026, 10, 31), months: 6 },
    });
  });

  it('a single day is its whole month', () => {
    expect(wholeMonthRange(d(2026, 10, 11), d(2026, 10, 11), 36)).toEqual({
      ok: true,
      value: { start: d(2026, 10, 1), end: d(2026, 10, 31), months: 1 },
    });
  });

  it('ends on the real last day: 30-day months, February, leap February', () => {
    const end = (y: number, m: number) => {
      const r = wholeMonthRange(d(y, m, 1), d(y, m, 1), 36);
      return r.ok ? r.value.end.day : null;
    };
    expect(end(2026, 4)).toBe(30);
    expect(end(2026, 2)).toBe(28);
    expect(end(2028, 2)).toBe(29);
    expect(end(2100, 2)).toBe(28);
    expect(end(2026, 12)).toBe(31);
  });

  it('spans a year boundary', () => {
    expect(wholeMonthRange(d(2025, 11, 20), d(2026, 2, 3), 36)).toEqual({
      ok: true,
      value: { start: d(2025, 11, 1), end: d(2026, 2, 28), months: 4 },
    });
  });

  it('exactly maxMonths is allowed; one more is RANGE_TOO_LONG', () => {
    expect(wholeMonthRange(d(2024, 1, 1), d(2026, 12, 31), 36).ok).toBe(true);
    expect(wholeMonthRange(d(2024, 1, 1), d(2027, 1, 1), 36)).toEqual({ ok: false, error: 'RANGE_TOO_LONG' });
  });

  it('from after to is RANGE_INVERTED, even within one month', () => {
    expect(wholeMonthRange(d(2026, 10, 15), d(2026, 10, 14), 36)).toEqual({ ok: false, error: 'RANGE_INVERTED' });
    expect(wholeMonthRange(d(2026, 11, 1), d(2026, 10, 31), 36)).toEqual({ ok: false, error: 'RANGE_INVERTED' });
  });
});
