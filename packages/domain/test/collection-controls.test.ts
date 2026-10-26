import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  checkCollectionControls,
  daysBetween,
  MIN_BACKDATE_REASON_LENGTH,
  type CollectionControlInput,
} from '../src/collection/controls.js';
import { addDays } from '../src/schedule/localDate.js';

const TODAY = { year: 2026, month: 9, day: 29 };
const LIMITS = { backdateWindowDays: 3, maxCollectionAmount: 100_000_000n, staffOverpaymentLimit: 1_000_000n };
const REASON = 'Makbuz şubede bulundu, tarih makbuzdan alındı';

const base = (over: Partial<CollectionControlInput> = {}): CollectionControlInput => ({
  amount: 50_000n,
  remainder: 0n,
  disposition: null,
  paidAt: TODAY,
  today: TODAY,
  fileOpenedOn: addDays(TODAY, -200),
  authority: 'STAFF',
  backdateReason: null,
  limits: LIMITS,
  ...over,
});

const code = (input: CollectionControlInput): string => {
  const r = checkCollectionControls(input);
  return r.ok ? 'OK' : r.error.code;
};

describe('daysBetween', () => {
  it('counts calendar days across month, year and leap-day boundaries', () => {
    expect(daysBetween({ year: 2026, month: 9, day: 26 }, TODAY)).toBe(3);
    expect(daysBetween({ year: 2025, month: 12, day: 31 }, { year: 2026, month: 1, day: 1 })).toBe(1);
    expect(daysBetween({ year: 2028, month: 2, day: 28 }, { year: 2028, month: 3, day: 1 })).toBe(2);
    expect(daysBetween(TODAY, { year: 2026, month: 9, day: 26 })).toBe(-3);
  });
});

describe('payment date', () => {
  it('accepts today and anything inside the window, for anyone, without a reason', () => {
    for (const back of [0, 1, 2, 3]) {
      const r = checkCollectionControls(base({ paidAt: addDays(TODAY, -back) }));
      expect(r).toEqual({ ok: true, value: { backdatedDays: back } });
    }
  });

  it('refuses any future date — even tomorrow, even for a supervisor', () => {
    for (const authority of ['STAFF', 'SUPERVISOR'] as const) {
      expect(code(base({ paidAt: addDays(TODAY, 1), authority, backdateReason: REASON }))).toBe('PAID_AT_IN_FUTURE');
      expect(code(base({ paidAt: { year: 2099, month: 1, day: 1 }, authority }))).toBe('PAID_AT_IN_FUTURE');
    }
  });

  it('refuses a date before the file was opened', () => {
    const opened = addDays(TODAY, -10);
    expect(code(base({ fileOpenedOn: opened, paidAt: addDays(opened, -1), authority: 'SUPERVISOR', backdateReason: REASON }))).toBe('PAID_AT_BEFORE_FILE');
    expect(code(base({ fileOpenedOn: opened, paidAt: opened, authority: 'SUPERVISOR', backdateReason: REASON }))).toBe('OK');
  });

  it('one day past the window: staff are refused, a supervisor needs a reason', () => {
    const paidAt = addDays(TODAY, -4);
    expect(code(base({ paidAt }))).toBe('BACKDATE_REQUIRES_SUPERVISOR');
    expect(code(base({ paidAt, backdateReason: REASON }))).toBe('BACKDATE_REQUIRES_SUPERVISOR'); // a reason does not make staff a supervisor
    expect(code(base({ paidAt, authority: 'SUPERVISOR' }))).toBe('BACKDATE_REASON_REQUIRED');
    expect(code(base({ paidAt, authority: 'SUPERVISOR', backdateReason: '   kısa   ' }))).toBe('BACKDATE_REASON_REQUIRED');
    const ok = checkCollectionControls(base({ paidAt, authority: 'SUPERVISOR', backdateReason: REASON }));
    expect(ok).toEqual({ ok: true, value: { backdatedDays: 4 } });
  });

  it('a reason of exactly the minimum length (after trimming) is enough', () => {
    const reason = `  ${'x'.repeat(MIN_BACKDATE_REASON_LENGTH)}  `;
    expect(code(base({ paidAt: addDays(TODAY, -30), authority: 'SUPERVISOR', backdateReason: reason }))).toBe('OK');
    expect(code(base({ paidAt: addDays(TODAY, -30), authority: 'SUPERVISOR', backdateReason: 'x'.repeat(MIN_BACKDATE_REASON_LENGTH - 1) }))).toBe('BACKDATE_REASON_REQUIRED');
  });

  it('property: staff can never post outside [today − window, today]', () => {
    fc.assert(
      fc.property(fc.integer({ min: -400, max: 400 }), (offset) => {
        const r = checkCollectionControls(base({ paidAt: addDays(TODAY, offset), backdateReason: REASON }));
        expect(r.ok).toBe(offset <= 0 && offset >= -LIMITS.backdateWindowDays);
      }),
    );
  });
});

describe('amount ceiling', () => {
  it('allows exactly the limit and refuses one kuruş more, for anyone', () => {
    expect(code(base({ amount: LIMITS.maxCollectionAmount }))).toBe('OK');
    for (const authority of ['STAFF', 'SUPERVISOR'] as const) {
      expect(code(base({ amount: LIMITS.maxCollectionAmount + 1n, authority }))).toBe('COLLECTION_AMOUNT_OVER_LIMIT');
    }
  });
});

describe('overpayment', () => {
  it('staff may bank a small remainder as an advance or offset it, up to the limit', () => {
    expect(code(base({ remainder: LIMITS.staffOverpaymentLimit, disposition: 'ADVANCE' }))).toBe('OK');
    expect(code(base({ remainder: 1n, disposition: 'OFFSET' }))).toBe('OK');
    expect(code(base({ remainder: LIMITS.staffOverpaymentLimit + 1n, disposition: 'ADVANCE' }))).toBe('OVERPAYMENT_REQUIRES_SUPERVISOR');
    expect(code(base({ remainder: LIMITS.staffOverpaymentLimit + 1n, disposition: 'OFFSET' }))).toBe('OVERPAYMENT_REQUIRES_SUPERVISOR');
  });

  it('staff may never flag any remainder for refund — the 50M ₺ fabricated-refund path', () => {
    expect(code(base({ remainder: 1n, disposition: 'REFUND' }))).toBe('REFUND_DISPOSITION_REQUIRES_SUPERVISOR');
    expect(code(base({ amount: 5_000_000_000n, remainder: 4_999_880_000n, disposition: 'REFUND', limits: { ...LIMITS, maxCollectionAmount: 10_000_000_000n } }))).toBe(
      'REFUND_DISPOSITION_REQUIRES_SUPERVISOR',
    );
  });

  it('a supervisor may do either, within the ceiling', () => {
    expect(code(base({ authority: 'SUPERVISOR', remainder: 50_000_000n, disposition: 'REFUND' }))).toBe('OK');
    expect(code(base({ authority: 'SUPERVISOR', remainder: 50_000_000n, disposition: 'ADVANCE' }))).toBe('OK');
  });

  it('no remainder, no overpayment rule', () => {
    expect(code(base({ remainder: 0n, disposition: 'REFUND' }))).toBe('OK');
  });
});

describe('order of checks and limits', () => {
  it('reports the ceiling before anything about the date', () => {
    expect(code(base({ amount: LIMITS.maxCollectionAmount + 1n, paidAt: addDays(TODAY, 5) }))).toBe('COLLECTION_AMOUNT_OVER_LIMIT');
  });

  it('rejects nonsensical limits loudly rather than silently allowing everything', () => {
    expect(() => checkCollectionControls(base({ limits: { ...LIMITS, maxCollectionAmount: 0n } }))).toThrow(RangeError);
    expect(() => checkCollectionControls(base({ limits: { ...LIMITS, backdateWindowDays: -1 } }))).toThrow(RangeError);
    expect(() => checkCollectionControls(base({ limits: { ...LIMITS, staffOverpaymentLimit: -1n } }))).toThrow(RangeError);
  });
});
