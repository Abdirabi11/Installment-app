import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { allocate, type AllocationMode, type InstallmentSnapshot } from '../src/allocation/allocation.js';
import type { LocalDate } from '../src/schedule/localDate.js';

const TODAY: LocalDate = { year: 2026, month: 6, day: 15 };

// Small, valid calendar dates spread across a wide enough range to exercise
// both "before TODAY" (overdue) and "after TODAY" (not yet due) cases.
const localDateArb: fc.Arbitrary<LocalDate> = fc.record({
  year: fc.constant(2026),
  month: fc.integer({ min: 1, max: 12 }),
  day: fc.integer({ min: 1, max: 28 }), // 28 keeps every month valid, sidesteps calendar edge cases here (covered in schedule.test.ts)
});

const positiveAmountArb = fc.bigInt({ min: 1n, max: 1_000_000n });

// remaining is always in [0, amount] — a snapshot invariant enforced by the
// caller (installment.paidAmount can never legitimately exceed its amount).
// ids are assigned per array below (they must be unique within a set).
const installmentArb: fc.Arbitrary<Omit<InstallmentSnapshot, 'id'>> = fc
  .record({
    seq: fc.integer({ min: 1, max: 1000 }),
    dueDate: localDateArb,
    amount: fc.bigInt({ min: 1n, max: 1_000_000n }),
  })
  .chain((partial) =>
    fc.bigInt({ min: 0n, max: partial.amount }).map((paidAmount) => ({ ...partial, paidAmount })),
  );

// Unique, non-empty installment sets with distinct ids.
const installmentsArb: fc.Arbitrary<InstallmentSnapshot[]> = fc
  .array(installmentArb, { minLength: 0, maxLength: 8 })
  .map((items) => items.map((item, i) => ({ ...item, id: `inst-${i}` })));

const sumRemaining = (installments: readonly InstallmentSnapshot[]): bigint =>
  installments.reduce((s, i) => s + (i.amount - i.paidAmount), 0n);

const sumAllocations = (allocations: readonly { amount: bigint }[]): bigint =>
  allocations.reduce((s, a) => s + a.amount, 0n);

describe('allocate — property: AUTO mode', () => {
  it('Σ allocations + remainder === amount (conservation of money)', () => {
    fc.assert(
      fc.property(positiveAmountArb, installmentsArb, (amount, installments) => {
        const result = allocate(amount, installments, { kind: 'AUTO' }, TODAY);
        expect(result.ok).toBe(true);
        if (result.ok) {
          expect(sumAllocations(result.value.allocations) + result.value.remainder).toBe(amount);
        }
      }),
    );
  });

  it('no allocation line ever exceeds its installment remaining capacity', () => {
    fc.assert(
      fc.property(positiveAmountArb, installmentsArb, (amount, installments) => {
        const result = allocate(amount, installments, { kind: 'AUTO' }, TODAY);
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        const byId = new Map(installments.map((i) => [i.id, i]));
        for (const line of result.value.allocations) {
          const installment = byId.get(line.installmentId);
          expect(installment).toBeDefined();
          if (installment) {
            expect(line.amount).toBeLessThanOrEqual(installment.amount - installment.paidAmount);
            expect(line.amount).toBeGreaterThan(0n);
          }
        }
      }),
    );
  });

  it('remainder is never negative', () => {
    fc.assert(
      fc.property(positiveAmountArb, installmentsArb, (amount, installments) => {
        const result = allocate(amount, installments, { kind: 'AUTO' }, TODAY);
        expect(result.ok).toBe(true);
        if (result.ok) {
          expect(result.value.remainder).toBeGreaterThanOrEqual(0n);
        }
      }),
    );
  });

  it('remainder is exactly max(0, amount - Σ open remaining)', () => {
    fc.assert(
      fc.property(positiveAmountArb, installmentsArb, (amount, installments) => {
        const result = allocate(amount, installments, { kind: 'AUTO' }, TODAY);
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        const totalOpen = sumRemaining(installments);
        const expected = amount > totalOpen ? amount - totalOpen : 0n;
        expect(result.value.remainder).toBe(expected);
      }),
    );
  });

  it('allocation lines are non-decreasing by (dueDate, seq)', () => {
    fc.assert(
      fc.property(positiveAmountArb, installmentsArb, (amount, installments) => {
        const result = allocate(amount, installments, { kind: 'AUTO' }, TODAY);
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        const byId = new Map(installments.map((i) => [i.id, i]));
        const touchedInOrder = result.value.allocations.map((a) => byId.get(a.installmentId)!);
        for (let i = 1; i < touchedInOrder.length; i++) {
          const prev = touchedInOrder[i - 1]!;
          const curr = touchedInOrder[i]!;
          const prevKey = prev.dueDate.year * 10000 + prev.dueDate.month * 100 + prev.dueDate.day;
          const currKey = curr.dueDate.year * 10000 + curr.dueDate.month * 100 + curr.dueDate.day;
          // '<=' on the seq tie-break: two different installments can
          // legitimately share the same dueDate and seq, in which case
          // stable-sort preserves input order rather than one "winning".
          const orderedByDate = prevKey < currKey || (prevKey === currKey && prev.seq <= curr.seq);
          expect(orderedByDate).toBe(true);
        }
      }),
    );
  });
});

describe('allocate — property: TARGETED mode', () => {
  // Always target the first installment when present, so the property holds
  // across a wide variety of generated snapshots without needing a valid id
  // for every draw.
  const withTarget = (installments: InstallmentSnapshot[]): { installments: InstallmentSnapshot[]; targetId: string } | null =>
    installments.length === 0 ? null : { installments, targetId: installments[0]!.id };

  it('Σ allocations + remainder === amount', () => {
    fc.assert(
      fc.property(positiveAmountArb, installmentsArb, (amount, installments) => {
        const t = withTarget(installments);
        fc.pre(t !== null);
        if (!t) return;
        const result = allocate(amount, t.installments, { kind: 'TARGETED', installmentId: t.targetId }, TODAY);
        expect(result.ok).toBe(true);
        if (result.ok) {
          expect(sumAllocations(result.value.allocations) + result.value.remainder).toBe(amount);
        }
      }),
    );
  });

  it('the target never receives more than min(amount, its remaining)', () => {
    fc.assert(
      fc.property(positiveAmountArb, installmentsArb, (amount, installments) => {
        const t = withTarget(installments);
        fc.pre(t !== null);
        if (!t) return;
        const target = t.installments.find((i) => i.id === t.targetId)!;
        const result = allocate(amount, t.installments, { kind: 'TARGETED', installmentId: t.targetId }, TODAY);
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        const targetLine = result.value.allocations.find((a) => a.installmentId === t.targetId);
        const expectedTargetAmount = amount < target.amount - target.paidAmount ? amount : target.amount - target.paidAmount;
        expect(targetLine?.amount ?? 0n).toBe(expectedTargetAmount);
      }),
    );
  });

  it('no allocation line ever exceeds its installment remaining capacity', () => {
    fc.assert(
      fc.property(positiveAmountArb, installmentsArb, (amount, installments) => {
        const t = withTarget(installments);
        fc.pre(t !== null);
        if (!t) return;
        const result = allocate(amount, t.installments, { kind: 'TARGETED', installmentId: t.targetId }, TODAY);
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        const byId = new Map(t.installments.map((i) => [i.id, i]));
        for (const line of result.value.allocations) {
          const installment = byId.get(line.installmentId)!;
          expect(line.amount).toBeLessThanOrEqual(installment.amount - installment.paidAmount);
        }
      }),
    );
  });
});

describe('allocate — property: MANUAL mode', () => {
  // Build a guaranteed-valid MANUAL request by drawing splits that respect
  // each installment's remaining cap, then setting amount = their exact sum
  // — this is the shape a well-formed API request would produce.
  const validManualArb = installmentsArb
    .filter((installments) => installments.some((i) => i.amount - i.paidAmount > 0n))
    .chain((installments) => {
      const open = installments.filter((i) => i.amount - i.paidAmount > 0n);
      return fc
        .subarray(open, { minLength: 1 })
        .chain((chosen) =>
          fc
            .tuple(...chosen.map((i) => fc.bigInt({ min: 1n, max: i.amount - i.paidAmount })))
            .map((amounts) => ({
              installments,
              splits: chosen.map((i, idx) => ({ installmentId: i.id, amount: amounts[idx]! })),
            })),
        );
    });

  it('valid splits always produce allocations identical to the input and zero remainder', () => {
    fc.assert(
      fc.property(validManualArb, ({ installments, splits }) => {
        const amount = splits.reduce((s, sp) => s + sp.amount, 0n);
        const mode: AllocationMode = { kind: 'MANUAL', splits };
        const result = allocate(amount, installments, mode, TODAY);
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.value.remainder).toBe(0n);
        expect(sumAllocations(result.value.allocations)).toBe(amount);
        expect(result.value.allocations).toEqual(splits);
      }),
    );
  });

  it('a split exceeding remaining capacity by 1 is always rejected (INV-3 boundary)', () => {
    fc.assert(
      fc.property(validManualArb, ({ installments, splits }) => {
        const first = splits[0]!;
        const installment = installments.find((i) => i.id === first.installmentId)!;
        const cap = installment.amount - installment.paidAmount;
        const overshoot = [{ installmentId: first.installmentId, amount: cap + 1n }, ...splits.slice(1)];
        const amount = overshoot.reduce((s, sp) => s + sp.amount, 0n);
        const result = allocate(amount, installments, { kind: 'MANUAL', splits: overshoot }, TODAY);
        expect(result).toEqual({
          ok: false,
          error: { code: 'MANUAL_SPLIT_EXCEEDS_REMAINING', message: expect.any(String) },
        });
      }),
    );
  });

  it('any amount other than the exact split sum is always rejected (INV-2)', () => {
    fc.assert(
      fc.property(validManualArb, fc.bigInt({ min: 1n, max: 10n }), ({ installments, splits }, delta) => {
        const trueSum = splits.reduce((s, sp) => s + sp.amount, 0n);
        const wrongAmount = trueSum + delta;
        const result = allocate(wrongAmount, installments, { kind: 'MANUAL', splits }, TODAY);
        expect(result).toEqual({
          ok: false,
          error: { code: 'MANUAL_SPLIT_SUM_MISMATCH', message: expect.any(String) },
        });
      }),
    );
  });
});
