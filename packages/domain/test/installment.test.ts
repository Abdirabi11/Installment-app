import { describe, expect, it } from 'vitest';

import { deriveInstallmentStatus } from '../src/state/installment.js';
import type { LocalDate } from '../src/schedule/localDate.js';

const d = (year: number, month: number, day: number): LocalDate => ({ year, month, day });

const TODAY = d(2026, 6, 15);

const base = {
  amount: 1000n,
  paidAmount: 0n,
  dueDate: TODAY,
  firstAllocationDate: null as LocalDate | null,
  today: TODAY,
  cancelled: false,
};

describe('deriveInstallmentStatus', () => {
  it('CANCELLED overrides every other condition', () => {
    expect(deriveInstallmentStatus({ ...base, cancelled: true })).toBe('CANCELLED');
    expect(deriveInstallmentStatus({ ...base, cancelled: true, paidAmount: 1000n })).toBe('CANCELLED');
    expect(deriveInstallmentStatus({ ...base, cancelled: true, dueDate: d(2020, 1, 1) })).toBe('CANCELLED');
  });

  describe('unpaid (paidAmount === 0)', () => {
    it('PENDING when due in the future', () => {
      expect(deriveInstallmentStatus({ ...base, dueDate: d(2026, 6, 16) })).toBe('PENDING');
    });

    it('DUE_TODAY when due exactly today', () => {
      expect(deriveInstallmentStatus({ ...base, dueDate: TODAY })).toBe('DUE_TODAY');
    });

    it('OVERDUE when due in the past', () => {
      expect(deriveInstallmentStatus({ ...base, dueDate: d(2026, 6, 14) })).toBe('OVERDUE');
    });
  });

  describe('partially paid (0 < paidAmount < amount)', () => {
    it('PARTIAL when due today', () => {
      expect(deriveInstallmentStatus({ ...base, paidAmount: 400n, dueDate: TODAY })).toBe('PARTIAL');
    });

    it('PARTIAL when due in the future', () => {
      expect(deriveInstallmentStatus({ ...base, paidAmount: 400n, dueDate: d(2026, 6, 16) })).toBe('PARTIAL');
    });

    it('PARTIAL_OVERDUE when due in the past', () => {
      expect(deriveInstallmentStatus({ ...base, paidAmount: 400n, dueDate: d(2026, 6, 14) })).toBe('PARTIAL_OVERDUE');
    });

    it('the smallest possible partial payment (1 minor unit) is still PARTIAL, not PAID', () => {
      expect(deriveInstallmentStatus({ ...base, paidAmount: 1n })).toBe('PARTIAL');
    });

    it('one minor unit short of full is still PARTIAL, not PAID', () => {
      expect(deriveInstallmentStatus({ ...base, paidAmount: 999n })).toBe('PARTIAL');
    });
  });

  describe('fully paid (paidAmount === amount)', () => {
    it('PAID_EARLY when the first allocation predates the due date', () => {
      expect(
        deriveInstallmentStatus({
          ...base,
          paidAmount: 1000n,
          dueDate: d(2026, 6, 20),
          firstAllocationDate: d(2026, 6, 10),
        }),
      ).toBe('PAID_EARLY');
    });

    it('PAID when the first allocation is exactly on the due date (not "early")', () => {
      expect(
        deriveInstallmentStatus({
          ...base,
          paidAmount: 1000n,
          dueDate: d(2026, 6, 20),
          firstAllocationDate: d(2026, 6, 20),
        }),
      ).toBe('PAID');
    });

    it('PAID when the first allocation is after the due date (paid late but eventually complete)', () => {
      expect(
        deriveInstallmentStatus({
          ...base,
          paidAmount: 1000n,
          dueDate: d(2026, 6, 10),
          firstAllocationDate: d(2026, 6, 20),
        }),
      ).toBe('PAID');
    });

    it('PAID when firstAllocationDate is null (defensive default, should not normally happen for a fully-paid line)', () => {
      expect(deriveInstallmentStatus({ ...base, paidAmount: 1000n, firstAllocationDate: null })).toBe('PAID');
    });

    it('treats an overpaid installment (paidAmount > amount) the same as fully paid — defensive, not an error', () => {
      expect(
        deriveInstallmentStatus({ ...base, paidAmount: 1200n, dueDate: d(2026, 6, 20), firstAllocationDate: d(2026, 6, 10) }),
      ).toBe('PAID_EARLY');
      expect(deriveInstallmentStatus({ ...base, paidAmount: 1200n })).toBe('PAID');
    });
  });

  describe('boundary: today crossing the due date over the life of an installment', () => {
    const dueDate = d(2026, 6, 15);

    it('the day before due: PENDING', () => {
      expect(deriveInstallmentStatus({ ...base, dueDate, today: d(2026, 6, 14) })).toBe('PENDING');
    });

    it('the due date itself: DUE_TODAY', () => {
      expect(deriveInstallmentStatus({ ...base, dueDate, today: d(2026, 6, 15) })).toBe('DUE_TODAY');
    });

    it('the day after due: OVERDUE', () => {
      expect(deriveInstallmentStatus({ ...base, dueDate, today: d(2026, 6, 16) })).toBe('OVERDUE');
    });
  });
});
