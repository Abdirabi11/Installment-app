import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  bucketDueDateRange,
  bucketFor,
  CURRENT_BUCKET,
  DEFAULT_AGING_BUCKETS,
  overdueDays,
  UNCLASSIFIED_BUCKET,
  type AgingBucketConfig,
} from '../src/aging/aging.js';
import { addDays, compareLocalDate, type LocalDate } from '../src/schedule/localDate.js';

describe('bucketFor', () => {
  it('returns CURRENT for zero and negative days (not overdue / due in the future)', () => {
    expect(bucketFor(0, DEFAULT_AGING_BUCKETS)).toBe(CURRENT_BUCKET);
    expect(bucketFor(-1, DEFAULT_AGING_BUCKETS)).toBe(CURRENT_BUCKET);
    expect(bucketFor(-365, DEFAULT_AGING_BUCKETS)).toBe(CURRENT_BUCKET);
  });

  it('classifies each default bucket at its lower boundary', () => {
    expect(bucketFor(1, DEFAULT_AGING_BUCKETS)).toBe('EARLY');
    expect(bucketFor(8, DEFAULT_AGING_BUCKETS)).toBe('FOLLOW_UP');
    expect(bucketFor(31, DEFAULT_AGING_BUCKETS)).toBe('SERIOUS');
    expect(bucketFor(61, DEFAULT_AGING_BUCKETS)).toBe('CRITICAL');
    expect(bucketFor(91, DEFAULT_AGING_BUCKETS)).toBe('LEGAL_CANDIDATE');
  });

  it('classifies each default bucket at its upper boundary', () => {
    expect(bucketFor(7, DEFAULT_AGING_BUCKETS)).toBe('EARLY');
    expect(bucketFor(30, DEFAULT_AGING_BUCKETS)).toBe('FOLLOW_UP');
    expect(bucketFor(60, DEFAULT_AGING_BUCKETS)).toBe('SERIOUS');
    expect(bucketFor(90, DEFAULT_AGING_BUCKETS)).toBe('CRITICAL');
  });

  it('the last bucket with maxDays: null is unbounded', () => {
    expect(bucketFor(91, DEFAULT_AGING_BUCKETS)).toBe('LEGAL_CANDIDATE');
    expect(bucketFor(1000, DEFAULT_AGING_BUCKETS)).toBe('LEGAL_CANDIDATE');
    expect(bucketFor(Number.MAX_SAFE_INTEGER, DEFAULT_AGING_BUCKETS)).toBe('LEGAL_CANDIDATE');
  });

  it('one day on either side of a boundary lands in the correct adjacent bucket', () => {
    expect(bucketFor(7, DEFAULT_AGING_BUCKETS)).toBe('EARLY');
    expect(bucketFor(8, DEFAULT_AGING_BUCKETS)).toBe('FOLLOW_UP');
    expect(bucketFor(30, DEFAULT_AGING_BUCKETS)).toBe('FOLLOW_UP');
    expect(bucketFor(31, DEFAULT_AGING_BUCKETS)).toBe('SERIOUS');
  });

  it('returns UNCLASSIFIED for a positive day count not covered by any bucket (config gap)', () => {
    const gappy: AgingBucketConfig[] = [
      { code: 'A', minDays: 1, maxDays: 10 },
      { code: 'B', minDays: 20, maxDays: 30 },
    ];
    expect(bucketFor(15, gappy)).toBe(UNCLASSIFIED_BUCKET);
  });

  it('works with the alternative §25.1 configuration (1–3/4–7/8–15/16–30/31–60/61–90/90+)', () => {
    const dashboardBuckets: AgingBucketConfig[] = [
      { code: 'B1', minDays: 1, maxDays: 3 },
      { code: 'B2', minDays: 4, maxDays: 7 },
      { code: 'B3', minDays: 8, maxDays: 15 },
      { code: 'B4', minDays: 16, maxDays: 30 },
      { code: 'B5', minDays: 31, maxDays: 60 },
      { code: 'B6', minDays: 61, maxDays: 90 },
      { code: 'B7', minDays: 91, maxDays: null },
    ];
    expect(bucketFor(1, dashboardBuckets)).toBe('B1');
    expect(bucketFor(3, dashboardBuckets)).toBe('B1');
    expect(bucketFor(4, dashboardBuckets)).toBe('B2');
    expect(bucketFor(15, dashboardBuckets)).toBe('B3');
    expect(bucketFor(16, dashboardBuckets)).toBe('B4');
    expect(bucketFor(90, dashboardBuckets)).toBe('B6');
    expect(bucketFor(91, dashboardBuckets)).toBe('B7');
  });

  it('an empty bucket config always yields UNCLASSIFIED for overdue days', () => {
    expect(bucketFor(5, [])).toBe(UNCLASSIFIED_BUCKET);
    expect(bucketFor(0, [])).toBe(CURRENT_BUCKET);
  });
});

describe('overdueDays', () => {
  it('is zero when due today', () => {
    expect(overdueDays({ year: 2026, month: 6, day: 15 }, { year: 2026, month: 6, day: 15 })).toBe(0);
  });

  it('is positive when the due date is in the past', () => {
    expect(overdueDays({ year: 2026, month: 6, day: 1 }, { year: 2026, month: 6, day: 15 })).toBe(14);
  });

  it('is negative when the due date is in the future', () => {
    expect(overdueDays({ year: 2026, month: 6, day: 20 }, { year: 2026, month: 6, day: 15 })).toBe(-5);
  });

  it('spans a month boundary correctly', () => {
    expect(overdueDays({ year: 2026, month: 1, day: 28 }, { year: 2026, month: 2, day: 3 })).toBe(6);
  });

  it('spans a leap-year February correctly', () => {
    expect(overdueDays({ year: 2024, month: 2, day: 27 }, { year: 2024, month: 3, day: 1 })).toBe(3);
  });

  it('composes with bucketFor end-to-end', () => {
    const dueDate = { year: 2026, month: 5, day: 1 };
    const today = { year: 2026, month: 5, day: 9 }; // 8 days overdue
    expect(bucketFor(overdueDays(dueDate, today), DEFAULT_AGING_BUCKETS)).toBe('FOLLOW_UP');
  });
});

describe('bucketDueDateRange', () => {
  const today = { year: 2026, month: 10, day: 2 };

  it('turns each bucket into the due dates it covers on a given day', () => {
    expect(bucketDueDateRange('EARLY', today)).toEqual({ from: { year: 2026, month: 9, day: 25 }, to: { year: 2026, month: 10, day: 1 } });
    expect(bucketDueDateRange('FOLLOW_UP', today)).toEqual({ from: { year: 2026, month: 9, day: 2 }, to: { year: 2026, month: 9, day: 24 } });
    expect(bucketDueDateRange('LEGAL_CANDIDATE', today)).toEqual({ to: { year: 2026, month: 7, day: 3 } }); // open-ended: 91+ days
    expect(bucketDueDateRange('NOPE', today)).toBeUndefined();
  });

  it('crosses month and leap-year boundaries', () => {
    expect(bucketDueDateRange('EARLY', { year: 2028, month: 3, day: 3 })).toEqual({ from: { year: 2028, month: 2, day: 25 }, to: { year: 2028, month: 3, day: 2 } });
  });

  it('a due date is in the range exactly when bucketFor() puts it in that bucket', () => {
    const inRange = (d: LocalDate, r: { from?: LocalDate; to: LocalDate }) =>
      (r.from === undefined || compareLocalDate(d, r.from) >= 0) && compareLocalDate(d, r.to) <= 0;
    fc.assert(
      fc.property(fc.date({ min: new Date(Date.UTC(2020, 0, 1)), max: new Date(Date.UTC(2035, 11, 31)) }), fc.integer({ min: -30, max: 400 }), (when, lateBy) => {
        const t = { year: when.getUTCFullYear(), month: when.getUTCMonth() + 1, day: when.getUTCDate() };
        const due = addDays(t, -lateBy);
        for (const b of DEFAULT_AGING_BUCKETS) {
          const r = bucketDueDateRange(b.code, t);
          if (!r) return false;
          if (inRange(due, r) !== (lateBy > 0 && bucketFor(overdueDays(due, t), DEFAULT_AGING_BUCKETS) === b.code)) return false;
        }
        return true;
      }),
    );
  });
});
