import { describe, expect, it } from 'vitest';

import { addDays, addMonthsWithAnchor, compareLocalDate, daysInMonth, isLeapYear } from '../src/schedule/localDate.js';

describe('isLeapYear', () => {
  it('2024 and 2000 are leap years', () => {
    expect(isLeapYear(2024)).toBe(true);
    expect(isLeapYear(2000)).toBe(true);
  });

  it('2023 and 1900 are not leap years (century rule)', () => {
    expect(isLeapYear(2023)).toBe(false);
    expect(isLeapYear(1900)).toBe(false);
  });
});

describe('daysInMonth', () => {
  it('February has 29 days in a leap year, 28 otherwise', () => {
    expect(daysInMonth(2024, 2)).toBe(29);
    expect(daysInMonth(2023, 2)).toBe(28);
  });

  it('handles 30/31-day months', () => {
    expect(daysInMonth(2026, 1)).toBe(31);
    expect(daysInMonth(2026, 4)).toBe(30);
  });
});

describe('addMonthsWithAnchor — §8 fixed due day', () => {
  it('31 → 28 Feb (non-leap) → 31 Mar, computed fresh from the anchor each time', () => {
    const base = { year: 2026, month: 1, day: 31 };
    expect(addMonthsWithAnchor(base, 0, 31)).toEqual({ year: 2026, month: 1, day: 31 });
    expect(addMonthsWithAnchor(base, 1, 31)).toEqual({ year: 2026, month: 2, day: 28 });
    expect(addMonthsWithAnchor(base, 2, 31)).toEqual({ year: 2026, month: 3, day: 31 });
  });

  it('31 → 29 Feb in a leap year', () => {
    const base = { year: 2024, month: 1, day: 31 };
    expect(addMonthsWithAnchor(base, 1, 31)).toEqual({ year: 2024, month: 2, day: 29 });
  });

  it('is not chained — April (30 days) does not permanently clamp the anchor for May', () => {
    // Anchor 31: Jan 31 -> Feb 28 -> Mar 31 -> Apr 30 -> May 31.
    // A chained (non-independent) implementation would carry Apr's clamped
    // 30 forward and never recover 31 in May.
    const base = { year: 2026, month: 1, day: 31 };
    expect(addMonthsWithAnchor(base, 3, 31)).toEqual({ year: 2026, month: 4, day: 30 });
    expect(addMonthsWithAnchor(base, 4, 31)).toEqual({ year: 2026, month: 5, day: 31 });
  });

  it('rolls over the year boundary', () => {
    const base = { year: 2026, month: 11, day: 15 };
    expect(addMonthsWithAnchor(base, 2, 15)).toEqual({ year: 2027, month: 1, day: 15 });
  });

  it('anchor below the month length is unaffected', () => {
    const base = { year: 2026, month: 1, day: 10 };
    expect(addMonthsWithAnchor(base, 1, 10)).toEqual({ year: 2026, month: 2, day: 10 });
  });
});

describe('addDays', () => {
  it('steps across a month boundary', () => {
    expect(addDays({ year: 2026, month: 1, day: 28 }, 7)).toEqual({ year: 2026, month: 2, day: 4 });
  });

  it('steps across a leap-year February', () => {
    expect(addDays({ year: 2024, month: 2, day: 27 }, 2)).toEqual({ year: 2024, month: 2, day: 29 });
  });

  it('steps across a year boundary', () => {
    expect(addDays({ year: 2026, month: 12, day: 28 }, 7)).toEqual({ year: 2027, month: 1, day: 4 });
  });
});

describe('compareLocalDate', () => {
  it('orders by year, then month, then day', () => {
    expect(compareLocalDate({ year: 2026, month: 1, day: 1 }, { year: 2027, month: 1, day: 1 })).toBe(-1);
    expect(compareLocalDate({ year: 2026, month: 2, day: 1 }, { year: 2026, month: 1, day: 1 })).toBe(1);
    expect(compareLocalDate({ year: 2026, month: 1, day: 5 }, { year: 2026, month: 1, day: 5 })).toBe(0);
  });
});
