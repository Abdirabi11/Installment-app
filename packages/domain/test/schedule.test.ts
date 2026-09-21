import { describe, expect, it } from 'vitest';

import type { LocalDate } from '../src/schedule/localDate.js';
import { generateSchedule, scheduleTotal, type GenerateScheduleInput } from '../src/schedule/schedule.js';

const d = (year: number, month: number, day: number): LocalDate => ({ year, month, day });

const baseInput = (overrides: Partial<GenerateScheduleInput> = {}): GenerateScheduleInput => ({
  totalAmount: 10_000n,
  downPayment: 0n,
  planType: 'EQUAL',
  count: 3,
  intervalType: 'MONTHLY',
  firstDueDate: d(2026, 1, 15),
  ...overrides,
});

describe('generateSchedule — EQUAL', () => {
  it('splits evenly with no remainder', () => {
    const result = generateSchedule(baseInput({ totalAmount: 9_000n, count: 3 }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.map((l) => l.amount)).toEqual([3_000n, 3_000n, 3_000n]);
  });

  it('floors and puts the entire remainder on the first installment', () => {
    // 10 / 3 = 3.33..., floor = 3, remainder = 1 → first line gets 3+1=4.
    const result = generateSchedule(baseInput({ totalAmount: 10n, count: 3 }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.map((l) => l.amount)).toEqual([4n, 3n, 3n]);
    expect(scheduleTotal(result.value)).toBe(10n);
  });

  it('subtracts downPayment before splitting', () => {
    const result = generateSchedule(baseInput({ totalAmount: 10_000n, downPayment: 1_000n, count: 3 }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(scheduleTotal(result.value)).toBe(9_000n);
  });

  it('assigns sequential seq numbers starting at 1', () => {
    const result = generateSchedule(baseInput({ count: 4 }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.map((l) => l.seq)).toEqual([1, 2, 3, 4]);
  });

  it('steps MONTHLY due dates using the fixed-due-day anchor across a month-end', () => {
    const result = generateSchedule(
      baseInput({ count: 3, firstDueDate: d(2026, 1, 31), fixedDueDay: 31, intervalType: 'MONTHLY' }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.map((l) => l.dueDate)).toEqual([d(2026, 1, 31), d(2026, 2, 28), d(2026, 3, 31)]);
  });

  it('defaults the anchor day to firstDueDate.day when fixedDueDay is omitted', () => {
    const result = generateSchedule(baseInput({ count: 2, firstDueDate: d(2026, 1, 31), intervalType: 'MONTHLY' }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.map((l) => l.dueDate)).toEqual([d(2026, 1, 31), d(2026, 2, 28)]);
  });

  it('handles leap-year February for a 31-anchor', () => {
    const result = generateSchedule(baseInput({ count: 2, firstDueDate: d(2024, 1, 31), fixedDueDay: 31 }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value[1]?.dueDate).toEqual(d(2024, 2, 29));
  });

  it('steps WEEKLY by 7 days and BIWEEKLY by 14', () => {
    const weekly = generateSchedule(baseInput({ count: 3, intervalType: 'WEEKLY', firstDueDate: d(2026, 1, 1) }));
    expect(weekly.ok).toBe(true);
    if (weekly.ok) {
      expect(weekly.value.map((l) => l.dueDate)).toEqual([d(2026, 1, 1), d(2026, 1, 8), d(2026, 1, 15)]);
    }

    const biweekly = generateSchedule(baseInput({ count: 3, intervalType: 'BIWEEKLY', firstDueDate: d(2026, 1, 1) }));
    expect(biweekly.ok).toBe(true);
    if (biweekly.ok) {
      expect(biweekly.value.map((l) => l.dueDate)).toEqual([d(2026, 1, 1), d(2026, 1, 15), d(2026, 1, 29)]);
    }
  });

  it('steps BIMONTHLY and QUARTERLY by 2 and 3 months', () => {
    const bimonthly = generateSchedule(baseInput({ count: 2, intervalType: 'BIMONTHLY', firstDueDate: d(2026, 1, 15) }));
    expect(bimonthly.ok).toBe(true);
    if (bimonthly.ok) expect(bimonthly.value.map((l) => l.dueDate)).toEqual([d(2026, 1, 15), d(2026, 3, 15)]);

    const quarterly = generateSchedule(baseInput({ count: 2, intervalType: 'QUARTERLY', firstDueDate: d(2026, 1, 15) }));
    expect(quarterly.ok).toBe(true);
    if (quarterly.ok) expect(quarterly.value.map((l) => l.dueDate)).toEqual([d(2026, 1, 15), d(2026, 4, 15)]);
  });

  it('rejects intervalType CUSTOM for an EQUAL plan (no auto-stepping rule)', () => {
    const result = generateSchedule(baseInput({ intervalType: 'CUSTOM' }));
    expect(result).toEqual({
      ok: false,
      error: { code: 'UNSUPPORTED_INTERVAL_FOR_AUTO_STEPPING', message: expect.any(String) },
    });
  });

  it('rejects a non-positive-integer count', () => {
    expect(generateSchedule(baseInput({ count: 0 })).ok).toBe(false);
    expect(generateSchedule(baseInput({ count: -1 })).ok).toBe(false);
    expect(generateSchedule(baseInput({ count: 1.5 })).ok).toBe(false);
  });

  it('rejects a negative downPayment', () => {
    const result = generateSchedule(baseInput({ downPayment: -1n }));
    expect(result).toEqual({ ok: false, error: { code: 'NEGATIVE_DOWN_PAYMENT', message: expect.any(String) } });
  });

  it('rejects downPayment exceeding totalAmount', () => {
    const result = generateSchedule(baseInput({ totalAmount: 100n, downPayment: 200n }));
    expect(result).toEqual({ ok: false, error: { code: 'DOWN_PAYMENT_EXCEEDS_TOTAL', message: expect.any(String) } });
  });

  it('rejects an out-of-range fixedDueDay', () => {
    const result = generateSchedule(baseInput({ fixedDueDay: 32 }));
    expect(result).toEqual({ ok: false, error: { code: 'INVALID_FIXED_DUE_DAY', message: expect.any(String) } });
  });
});

describe('generateSchedule — CUSTOM', () => {
  const customLines = [
    { dueDate: d(2026, 1, 10), amount: 1_000n },
    { dueDate: d(2026, 2, 10), amount: 2_000n },
    { dueDate: d(2026, 3, 10), amount: 3_000n },
  ];

  it('uses the lines verbatim, in order', () => {
    const result = generateSchedule(baseInput({ planType: 'CUSTOM', count: 3, customLines }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toEqual([
      { seq: 1, dueDate: d(2026, 1, 10), amount: 1_000n },
      { seq: 2, dueDate: d(2026, 2, 10), amount: 2_000n },
      { seq: 3, dueDate: d(2026, 3, 10), amount: 3_000n },
    ]);
  });

  it('does not itself enforce INV-1 — a custom total may legitimately differ from totalAmount at preview time', () => {
    const result = generateSchedule(baseInput({ planType: 'CUSTOM', totalAmount: 999_999n, count: 3, customLines }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(scheduleTotal(result.value)).not.toBe(999_999n);
  });

  it('rejects missing customLines', () => {
    const result = generateSchedule(baseInput({ planType: 'CUSTOM', count: 1 }));
    expect(result).toEqual({ ok: false, error: { code: 'CUSTOM_LINES_REQUIRED', message: expect.any(String) } });
  });

  it('rejects empty customLines array', () => {
    const result = generateSchedule(baseInput({ planType: 'CUSTOM', count: 0, customLines: [] }));
    expect(result.ok).toBe(false);
  });

  it('rejects a non-positive line amount', () => {
    const result = generateSchedule(
      baseInput({
        planType: 'CUSTOM',
        count: 2,
        customLines: [
          { dueDate: d(2026, 1, 10), amount: 0n },
          { dueDate: d(2026, 2, 10), amount: 1_000n },
        ],
      }),
    );
    expect(result).toEqual({ ok: false, error: { code: 'CUSTOM_LINE_NON_POSITIVE_AMOUNT', message: expect.any(String) } });
  });

  it('rejects dates that are not strictly ascending', () => {
    const result = generateSchedule(
      baseInput({
        planType: 'CUSTOM',
        count: 2,
        customLines: [
          { dueDate: d(2026, 2, 10), amount: 1_000n },
          { dueDate: d(2026, 1, 10), amount: 1_000n },
        ],
      }),
    );
    expect(result).toEqual({ ok: false, error: { code: 'CUSTOM_LINES_NOT_ASCENDING', message: expect.any(String) } });
  });

  it('rejects two lines on the same date (not strictly ascending)', () => {
    const result = generateSchedule(
      baseInput({
        planType: 'CUSTOM',
        count: 2,
        customLines: [
          { dueDate: d(2026, 1, 10), amount: 1_000n },
          { dueDate: d(2026, 1, 10), amount: 1_000n },
        ],
      }),
    );
    expect(result.ok).toBe(false);
  });

  it('rejects a count that does not match the number of customLines', () => {
    const result = generateSchedule(baseInput({ planType: 'CUSTOM', count: 5, customLines }));
    expect(result).toEqual({ ok: false, error: { code: 'CUSTOM_LINES_COUNT_MISMATCH', message: expect.any(String) } });
  });
});

describe('generateSchedule — HYBRID', () => {
  const leading = [
    { dueDate: d(2026, 1, 15), amount: 1_000n },
    { dueDate: d(2026, 2, 15), amount: 1_000n },
  ];

  it('keeps the leading lines verbatim, then splits the remaining balance EQUAL over the tail', () => {
    const result = generateSchedule(
      baseInput({
        planType: 'HYBRID',
        totalAmount: 10_000n,
        downPayment: 0n,
        count: 5,
        customLines: leading,
        firstDueDate: d(2026, 3, 15),
        intervalType: 'MONTHLY',
      }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.slice(0, 2)).toEqual([
      { seq: 1, dueDate: d(2026, 1, 15), amount: 1_000n },
      { seq: 2, dueDate: d(2026, 2, 15), amount: 1_000n },
    ]);
    // Remaining balance = 10,000 - 2,000 = 8,000 over 3 EQUAL lines:
    // floor(8000/3) = 2666, remainder 2 goes entirely to the first tail line.
    const tail = result.value.slice(2);
    expect(tail.map((l) => l.amount)).toEqual([2_668n, 2_666n, 2_666n]);
    expect(tail.map((l) => l.dueDate)).toEqual([d(2026, 3, 15), d(2026, 4, 15), d(2026, 5, 15)]);
    expect(scheduleTotal(result.value)).toBe(10_000n);
  });

  it('subtracts downPayment and the leading-line total before splitting the EQUAL tail', () => {
    const result = generateSchedule(
      baseInput({
        planType: 'HYBRID',
        totalAmount: 10_000n,
        downPayment: 1_000n,
        count: 4,
        customLines: leading,
        firstDueDate: d(2026, 3, 15),
      }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // 10,000 - 1,000 (down) - 2,000 (leading) = 7,000 over 2 EQUAL lines.
    expect(result.value.slice(2).map((l) => l.amount)).toEqual([3_500n, 3_500n]);
  });

  it('rejects when customLines alone consume the entire count', () => {
    const result = generateSchedule(
      baseInput({ planType: 'HYBRID', count: 2, customLines: leading, firstDueDate: d(2026, 3, 15) }),
    );
    expect(result).toEqual({
      ok: false,
      error: { code: 'HYBRID_LEADING_LINES_EXCEED_COUNT', message: expect.any(String) },
    });
  });

  it('rejects a firstDueDate before the last leading line', () => {
    const result = generateSchedule(
      baseInput({ planType: 'HYBRID', count: 3, customLines: leading, firstDueDate: d(2026, 1, 20) }),
    );
    expect(result).toEqual({
      ok: false,
      error: { code: 'HYBRID_FIRST_DUE_DATE_BEFORE_LEADING_LINES', message: expect.any(String) },
    });
  });

  it('rejects when downPayment plus leading lines exceed totalAmount', () => {
    const result = generateSchedule(
      baseInput({
        planType: 'HYBRID',
        totalAmount: 1_500n,
        downPayment: 0n,
        count: 3,
        customLines: leading,
        firstDueDate: d(2026, 3, 15),
      }),
    );
    expect(result).toEqual({ ok: false, error: { code: 'DOWN_PAYMENT_EXCEEDS_TOTAL', message: expect.any(String) } });
  });
});
