import { describe, expect, it } from 'vitest';

import { allocate, type InstallmentSnapshot } from '../src/allocation/allocation.js';
import type { LocalDate } from '../src/schedule/localDate.js';

const d = (year: number, month: number, day: number): LocalDate => ({ year, month, day });

const inst = (id: string, seq: number, dueDate: LocalDate, amount: bigint, paidAmount = 0n): InstallmentSnapshot => ({
  id,
  seq,
  dueDate,
  amount,
  paidAmount,
});

const TODAY = d(2026, 6, 15);

describe('allocate — input validation', () => {
  it('rejects a negative amount', () => {
    const result = allocate(-1n, [], { kind: 'AUTO' }, TODAY);
    expect(result).toEqual({ ok: false, error: { code: 'NEGATIVE_AMOUNT', message: expect.any(String) } });
  });

  it('rejects a zero amount', () => {
    const result = allocate(0n, [], { kind: 'AUTO' }, TODAY);
    expect(result).toEqual({ ok: false, error: { code: 'ZERO_AMOUNT', message: expect.any(String) } });
  });
});

describe('allocate — AUTO mode', () => {
  it('fills the oldest open installment first, exact match', () => {
    const installments = [
      inst('i1', 1, d(2026, 1, 1), 1000n),
      inst('i2', 2, d(2026, 2, 1), 1000n),
    ];
    const result = allocate(1000n, installments, { kind: 'AUTO' }, TODAY);
    expect(result).toEqual({
      ok: true,
      value: { allocations: [{ installmentId: 'i1', amount: 1000n }], remainder: 0n, warnings: [] },
    });
  });

  it('spills over into the next installment once the first is filled', () => {
    const installments = [
      inst('i1', 1, d(2026, 1, 1), 1000n),
      inst('i2', 2, d(2026, 2, 1), 1000n),
    ];
    const result = allocate(1500n, installments, { kind: 'AUTO' }, TODAY);
    expect(result).toEqual({
      ok: true,
      value: {
        allocations: [
          { installmentId: 'i1', amount: 1000n },
          { installmentId: 'i2', amount: 500n },
        ],
        remainder: 0n,
        warnings: [],
      },
    });
  });

  it('orders by dueDate ASC, seq ASC — not array order', () => {
    const installments = [
      inst('later', 2, d(2026, 3, 1), 500n),
      inst('earlier', 1, d(2026, 1, 1), 500n),
    ];
    const result = allocate(500n, installments, { kind: 'AUTO' }, TODAY);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.allocations).toEqual([{ installmentId: 'earlier', amount: 500n }]);
    }
  });

  it('breaks ties on the same dueDate by seq ASC', () => {
    const installments = [
      inst('seq2', 2, d(2026, 1, 1), 500n),
      inst('seq1', 1, d(2026, 1, 1), 500n),
    ];
    const result = allocate(500n, installments, { kind: 'AUTO' }, TODAY);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.allocations).toEqual([{ installmentId: 'seq1', amount: 500n }]);
    }
  });

  it('skips fully-paid installments (produces a partial payment as a natural consequence)', () => {
    const installments = [
      inst('paid', 1, d(2026, 1, 1), 1000n, 1000n),
      inst('open', 2, d(2026, 2, 1), 1000n),
    ];
    const result = allocate(400n, installments, { kind: 'AUTO' }, TODAY);
    expect(result).toEqual({
      ok: true,
      value: { allocations: [{ installmentId: 'open', amount: 400n }], remainder: 0n, warnings: [] },
    });
  });

  it('reports the full amount as remainder when there are no open installments (overpayment)', () => {
    const installments = [inst('paid', 1, d(2026, 1, 1), 1000n, 1000n)];
    const result = allocate(500n, installments, { kind: 'AUTO' }, TODAY);
    expect(result).toEqual({ ok: true, value: { allocations: [], remainder: 500n, warnings: [] } });
  });

  it('reports the leftover as remainder when payment exceeds all open installments combined', () => {
    const installments = [inst('i1', 1, d(2026, 1, 1), 1000n)];
    const result = allocate(1500n, installments, { kind: 'AUTO' }, TODAY);
    expect(result).toEqual({
      ok: true,
      value: { allocations: [{ installmentId: 'i1', amount: 1000n }], remainder: 500n, warnings: [] },
    });
  });

  it('produces a partial-payment allocation smaller than the installment amount', () => {
    const installments = [inst('i1', 1, d(2026, 1, 1), 1000n)];
    const result = allocate(300n, installments, { kind: 'AUTO' }, TODAY);
    expect(result).toEqual({
      ok: true,
      value: { allocations: [{ installmentId: 'i1', amount: 300n }], remainder: 0n, warnings: [] },
    });
  });
});

describe('allocate — TARGETED mode', () => {
  it('allocates to the target up to its remaining, no excess', () => {
    // Dates after TODAY (2026-06-15) — neither installment is overdue, so
    // this test is isolated from the WARN_OLDER_OVERDUE_EXISTS behaviour.
    const installments = [inst('i1', 1, d(2026, 7, 1), 1000n), inst('i2', 2, d(2026, 8, 1), 1000n)];
    const result = allocate(600n, installments, { kind: 'TARGETED', installmentId: 'i2' }, TODAY);
    expect(result).toEqual({
      ok: true,
      value: { allocations: [{ installmentId: 'i2', amount: 600n }], remainder: 0n, warnings: [] },
    });
  });

  it('cascades excess to AUTO across the remaining open installments', () => {
    // Dates after TODAY (2026-06-15) — isolated from the overdue warning.
    const installments = [
      inst('i1', 1, d(2026, 7, 1), 500n),
      inst('i2', 2, d(2026, 8, 1), 1000n),
      inst('i3', 3, d(2026, 9, 1), 1000n),
    ];
    const result = allocate(1200n, installments, { kind: 'TARGETED', installmentId: 'i2' }, TODAY);
    expect(result).toEqual({
      ok: true,
      value: {
        allocations: [
          { installmentId: 'i2', amount: 1000n },
          { installmentId: 'i1', amount: 200n }, // cascade picks the oldest due date, not i3
        ],
        remainder: 0n,
        warnings: [],
      },
    });
  });

  it('targeting an already fully-paid installment sends the entire amount to AUTO', () => {
    const installments = [inst('paid', 1, d(2026, 1, 1), 500n, 500n), inst('open', 2, d(2026, 2, 1), 1000n)];
    const result = allocate(400n, installments, { kind: 'TARGETED', installmentId: 'paid' }, TODAY);
    expect(result).toEqual({
      ok: true,
      value: { allocations: [{ installmentId: 'open', amount: 400n }], remainder: 0n, warnings: [] },
    });
  });

  it('rejects an unknown installmentId', () => {
    const result = allocate(100n, [inst('i1', 1, d(2026, 1, 1), 1000n)], { kind: 'TARGETED', installmentId: 'ghost' }, TODAY);
    expect(result).toEqual({ ok: false, error: { code: 'INSTALLMENT_NOT_FOUND', message: expect.any(String) } });
  });

  it('emits WARN_OLDER_OVERDUE_EXISTS when an older, overdue installment was bypassed', () => {
    const installments = [
      inst('overdue', 1, d(2026, 1, 1), 500n), // before TODAY (2026-06-15) — overdue
      inst('target', 2, d(2026, 7, 1), 500n), // after TODAY — not yet due
    ];
    const result = allocate(500n, installments, { kind: 'TARGETED', installmentId: 'target' }, TODAY);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.warnings).toEqual([{ code: 'WARN_OLDER_OVERDUE_EXISTS', message: expect.any(String) }]);
    }
  });

  it('does not warn when the older installment is not yet overdue (merely earlier)', () => {
    const installments = [
      inst('earlier-not-due', 1, d(2026, 7, 1), 500n), // after TODAY — earlier than target but not overdue
      inst('target', 2, d(2026, 8, 1), 500n),
    ];
    const result = allocate(500n, installments, { kind: 'TARGETED', installmentId: 'target' }, TODAY);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.warnings).toEqual([]);
    }
  });

  it('does not warn when the only older installment is already fully paid', () => {
    const installments = [
      inst('overdue-paid', 1, d(2026, 1, 1), 500n, 500n),
      inst('target', 2, d(2026, 7, 1), 500n),
    ];
    const result = allocate(500n, installments, { kind: 'TARGETED', installmentId: 'target' }, TODAY);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.warnings).toEqual([]);
    }
  });

  it('does not warn when targeting the oldest overdue installment itself', () => {
    const installments = [inst('target', 1, d(2026, 1, 1), 500n), inst('newer', 2, d(2026, 7, 1), 500n)];
    const result = allocate(500n, installments, { kind: 'TARGETED', installmentId: 'target' }, TODAY);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.warnings).toEqual([]);
    }
  });
});

describe('allocate — MANUAL mode', () => {
  it('applies the splits exactly as given when valid', () => {
    const installments = [inst('i1', 1, d(2026, 1, 1), 1000n), inst('i2', 2, d(2026, 2, 1), 1000n)];
    const result = allocate(
      700n,
      installments,
      { kind: 'MANUAL', splits: [{ installmentId: 'i1', amount: 300n }, { installmentId: 'i2', amount: 400n }] },
      TODAY,
    );
    expect(result).toEqual({
      ok: true,
      value: {
        allocations: [
          { installmentId: 'i1', amount: 300n },
          { installmentId: 'i2', amount: 400n },
        ],
        remainder: 0n,
        warnings: [],
      },
    });
  });

  it('rejects when splits do not sum to amount (INV-2)', () => {
    const installments = [inst('i1', 1, d(2026, 1, 1), 1000n)];
    const result = allocate(700n, installments, { kind: 'MANUAL', splits: [{ installmentId: 'i1', amount: 600n }] }, TODAY);
    expect(result).toEqual({ ok: false, error: { code: 'MANUAL_SPLIT_SUM_MISMATCH', message: expect.any(String) } });
  });

  it('rejects when a split exceeds the installment remaining debt (INV-3)', () => {
    const installments = [inst('i1', 1, d(2026, 1, 1), 1000n, 800n)]; // only 200 remaining
    const result = allocate(200n, installments, { kind: 'MANUAL', splits: [{ installmentId: 'i1', amount: 200n }] }, TODAY);
    expect(result.ok).toBe(true); // exactly at the cap is fine

    const overResult = allocate(
      201n,
      installments,
      { kind: 'MANUAL', splits: [{ installmentId: 'i1', amount: 201n }] },
      TODAY,
    );
    expect(overResult).toEqual({
      ok: false,
      error: { code: 'MANUAL_SPLIT_EXCEEDS_REMAINING', message: expect.any(String) },
    });
  });

  it('rejects a split referencing an installment outside the given set', () => {
    const result = allocate(
      100n,
      [inst('i1', 1, d(2026, 1, 1), 1000n)],
      { kind: 'MANUAL', splits: [{ installmentId: 'ghost', amount: 100n }] },
      TODAY,
    );
    expect(result).toEqual({ ok: false, error: { code: 'INSTALLMENT_NOT_FOUND', message: expect.any(String) } });
  });

  it('rejects a non-positive split amount', () => {
    const installments = [inst('i1', 1, d(2026, 1, 1), 1000n), inst('i2', 2, d(2026, 2, 1), 1000n)];
    const result = allocate(
      1000n,
      installments,
      {
        kind: 'MANUAL',
        splits: [
          { installmentId: 'i1', amount: 1000n },
          { installmentId: 'i2', amount: 0n },
        ],
      },
      TODAY,
    );
    expect(result).toEqual({ ok: false, error: { code: 'MANUAL_SPLIT_NON_POSITIVE', message: expect.any(String) } });
  });

  it('rejects a duplicate installmentId across splits', () => {
    const installments = [inst('i1', 1, d(2026, 1, 1), 1000n)];
    const result = allocate(
      1000n,
      installments,
      {
        kind: 'MANUAL',
        splits: [
          { installmentId: 'i1', amount: 400n },
          { installmentId: 'i1', amount: 600n },
        ],
      },
      TODAY,
    );
    expect(result).toEqual({
      ok: false,
      error: { code: 'MANUAL_SPLIT_DUPLICATE_INSTALLMENT', message: expect.any(String) },
    });
  });

  it('rejects an empty splits array', () => {
    const result = allocate(100n, [], { kind: 'MANUAL', splits: [] }, TODAY);
    expect(result).toEqual({ ok: false, error: { code: 'MANUAL_SPLITS_EMPTY', message: expect.any(String) } });
  });

  it('never produces a remainder — MANUAL is exact by construction', () => {
    const installments = [inst('i1', 1, d(2026, 1, 1), 1000n)];
    const result = allocate(1000n, installments, { kind: 'MANUAL', splits: [{ installmentId: 'i1', amount: 1000n }] }, TODAY);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.remainder).toBe(0n);
    }
  });
});
