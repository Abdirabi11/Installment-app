import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  changeTotals,
  classifyDueDateChange,
  linesTotal,
  openLines,
  overdueTotal,
  rebaseDueDateChange,
  reduceLines,
  reinstateLines,
  rescheduleLines,
  shiftDueDates,
  writeOffLines,
  type PlanLine,
} from '../src/planChange/planChange.js';
import { daysBetween } from '../src/collection/controls.js';
import type { LocalDate } from '../src/schedule/localDate.js';
import type { CarryForwardInstallment } from '../src/state/carryForward.js';

const d = (year: number, month: number, day: number): LocalDate => ({ year, month, day });
const TODAY = d(2026, 11, 1);

const inst = (id: string, seq: number, dueDate: LocalDate, amount: bigint, paidAmount = 0n, cancelled = false): CarryForwardInstallment => ({
  id,
  seq,
  dueDate,
  amount,
  paidAmount,
  cancelled,
});
const line = (id: string, seq: number, dueDate: LocalDate, amount: bigint): PlanLine => ({ sourceInstallmentId: id, seq, dueDate, amount });
const code = <T,>(r: { ok: true; value: T } | { ok: false; error: { code: string } }): string => (r.ok ? 'OK' : r.error.code);

describe('openLines', () => {
  it('keeps only what is still owed, per installment, in seq order; fully paid and cancelled lines stay behind', () => {
    const lines = openLines([
      inst('c', 3, d(2026, 12, 10), 20_000_00n),
      inst('a', 1, d(2026, 10, 10), 20_000_00n, 20_000_00n),
      inst('b', 2, d(2026, 11, 10), 20_000_00n, 5_000_00n),
      inst('x', 4, d(2027, 1, 10), 20_000_00n, 0n, true),
    ]);
    expect(lines.map((l) => [l.seq, l.amount])).toEqual([
      [2, 15_000_00n],
      [3, 20_000_00n],
    ]);
  });

  it('a Devreden Bakiye remainder keeps the date it was carried to (§8.1), so it does not turn overdue', () => {
    // #1: 18.000 of 20.000 paid — its 2.000 is owed with #2, on #2's date.
    const lines = openLines([inst('a', 1, d(2026, 10, 10), 20_000_00n, 18_000_00n), inst('b', 2, d(2026, 11, 10), 20_000_00n)]);
    expect(lines).toEqual([line('a', 1, d(2026, 11, 10), 2_000_00n), line('b', 2, d(2026, 11, 10), 20_000_00n)]);
  });

  it('a partly paid LAST line keeps its own date (nothing to carry to)', () => {
    const lines = openLines([inst('a', 1, d(2026, 9, 10), 100n, 100n), inst('b', 2, d(2026, 10, 10), 100n, 40n)]);
    expect(lines).toEqual([line('b', 2, d(2026, 10, 10), 60n)]);
  });
});

describe('overdueTotal — §25 Gecikmiş Bakiye', () => {
  it('sums the open lines due before today; today and later are not overdue', () => {
    const lines = [line('a', 1, d(2026, 10, 31), 100n), line('b', 2, TODAY, 200n), line('c', 3, d(2026, 12, 1), 300n)];
    expect(overdueTotal(lines, TODAY)).toBe(100n);
    expect(overdueTotal([], TODAY)).toBe(0n);
  });
});

describe('daysBetween', () => {
  it('counts calendar days across months, years and leap days', () => {
    expect(daysBetween(d(2026, 11, 1), d(2026, 11, 1))).toBe(0);
    expect(daysBetween(d(2026, 11, 1), d(2026, 12, 1))).toBe(30);
    expect(daysBetween(d(2026, 12, 31), d(2027, 1, 1))).toBe(1);
    expect(daysBetween(d(2028, 2, 28), d(2028, 3, 1))).toBe(2);
    expect(daysBetween(d(2026, 11, 10), d(2026, 11, 1))).toBe(-9);
  });
});

describe('rescheduleLines — vade değiştirme', () => {
  const lines = [line('a', 1, d(2026, 11, 10), 100n), line('b', 2, d(2026, 12, 10), 100n), line('c', 3, d(2027, 1, 31), 100n)];

  it('moves the chosen installments, the rest keep their dates, amounts never change (Σ equal, INV-1)', () => {
    const r = rescheduleLines(lines, [{ sourceInstallmentId: 'b', dueDate: d(2026, 12, 20) }], TODAY);
    expect(r.ok && r.value.map((l) => [l.seq, l.dueDate, l.amount])).toEqual([
      [1, d(2026, 11, 10), 100n],
      [2, d(2026, 12, 20), 100n],
      [3, d(2027, 1, 31), 100n],
    ]);
    expect(r.ok && linesTotal(r.value)).toBe(linesTotal(lines));
  });

  it('may move a line earlier, to today, or past a later line (dates need not follow seq order)', () => {
    expect(code(rescheduleLines(lines, [{ sourceInstallmentId: 'c', dueDate: TODAY }], TODAY))).toBe('OK');
    expect(code(rescheduleLines(lines, [{ sourceInstallmentId: 'a', dueDate: d(2027, 2, 1) }], TODAY))).toBe('OK');
  });

  it('refuses a date before today, unknown or duplicate installments, nothing open, and a change that changes nothing', () => {
    expect(code(rescheduleLines(lines, [{ sourceInstallmentId: 'a', dueDate: d(2026, 10, 31) }], TODAY))).toBe('DUE_DATE_IN_PAST');
    expect(code(rescheduleLines(lines, [{ sourceInstallmentId: 'zz', dueDate: d(2027, 1, 1) }], TODAY))).toBe('UNKNOWN_INSTALLMENT');
    expect(
      code(
        rescheduleLines(
          lines,
          [
            { sourceInstallmentId: 'c', dueDate: d(2027, 2, 1) },
            { sourceInstallmentId: 'c', dueDate: d(2027, 3, 1) },
          ],
          TODAY,
        ),
      ),
    ).toBe('DUPLICATE_INSTALLMENT');
    expect(code(rescheduleLines(lines, [{ sourceInstallmentId: 'a', dueDate: d(2026, 11, 10) }], TODAY))).toBe('NO_CHANGE');
    expect(code(rescheduleLines([], [{ sourceInstallmentId: 'a', dueDate: d(2027, 1, 1) }], TODAY))).toBe('NOTHING_OPEN');
  });

  it('an overdue line that is not moved may stay in the past', () => {
    const overdue = [line('a', 1, d(2026, 9, 10), 100n), line('b', 2, d(2026, 12, 10), 100n)];
    expect(code(rescheduleLines(overdue, [{ sourceInstallmentId: 'b', dueDate: d(2027, 1, 10) }], TODAY))).toBe('OK');
  });

  it('a carried remainder (Devreden Bakiye) is rescheduled from its effective date, not its contractual one', () => {
    const open = openLines([inst('a', 1, d(2026, 10, 10), 20_000_00n, 18_000_00n), inst('b', 2, d(2026, 11, 10), 20_000_00n)]);
    // a's 2.000 is owed on 10.11 — moving b alone leaves a on 10.11.
    const r = rescheduleLines(open, [{ sourceInstallmentId: 'b', dueDate: d(2026, 12, 10) }], TODAY);
    expect(r.ok && r.value.map((l) => [l.seq, l.dueDate])).toEqual([
      [1, d(2026, 11, 10)],
      [2, d(2026, 12, 10)],
    ]);
  });
});

describe('shiftDueDates — "kalan tüm taksitleri N ay ertele"', () => {
  const lines = [line('a', 1, d(2026, 11, 10), 100n), line('b', 2, d(2026, 12, 10), 100n), line('c', 3, d(2027, 1, 31), 100n)];

  it('by months keeps the day of month, clamped (31 Jan + 1 → 28 Feb); by days crosses months', () => {
    expect(shiftDueDates(lines, 'MONTHS', 1).map((c) => c.dueDate)).toEqual([d(2026, 12, 10), d(2027, 1, 10), d(2027, 2, 28)]);
    expect(shiftDueDates(lines, 'DAYS', 25).map((c) => c.dueDate)).toEqual([d(2026, 12, 5), d(2027, 1, 4), d(2027, 2, 25)]);
  });

  it('fills one change per open line, in seq order, which rescheduleLines accepts', () => {
    const changes = shiftDueDates([...lines].reverse(), 'MONTHS', 2);
    expect(changes.map((c) => c.sourceInstallmentId)).toEqual(['a', 'b', 'c']);
    expect(code(rescheduleLines(lines, changes, TODAY))).toBe('OK');
  });
});

describe('classifyDueDateChange — DUE_DATE_CHANGE_FREE_DAYS', () => {
  const before = [line('a', 1, d(2026, 11, 10), 100n), line('b', 2, d(2026, 12, 10), 100n)];
  const moved = (aDate: LocalDate, bDate: LocalDate): PlanLine[] => [line('a', 1, aDate, 100n), line('b', 2, bDate, 100n)];

  it('free days 0 (default): any postponement needs approval', () => {
    expect(classifyDueDateChange(before, moved(d(2026, 11, 11), d(2026, 12, 10)), 0)).toEqual({ maxPostponementDays: 1, withinFreeDays: false });
  });

  it('a postponement of every changed line by ≤ N days is within the limit; N + 1 is not', () => {
    expect(classifyDueDateChange(before, moved(d(2026, 11, 17), d(2026, 12, 15)), 7)).toEqual({ maxPostponementDays: 7, withinFreeDays: true });
    expect(classifyDueDateChange(before, moved(d(2026, 11, 18), d(2026, 12, 10)), 7)).toEqual({ maxPostponementDays: 8, withinFreeDays: false });
  });

  it('moving dates earlier never needs approval, whatever the limit', () => {
    expect(classifyDueDateChange(before, moved(d(2026, 11, 5), d(2026, 12, 1)), 0)).toEqual({ maxPostponementDays: -5, withinFreeDays: true });
  });

  it('a mix of earlier and later is judged by the largest postponement', () => {
    expect(classifyDueDateChange(before, moved(d(2026, 11, 1), d(2026, 12, 13)), 3)).toEqual({ maxPostponementDays: 3, withinFreeDays: true });
    expect(classifyDueDateChange(before, moved(d(2026, 11, 1), d(2026, 12, 14)), 3)).toEqual({ maxPostponementDays: 4, withinFreeDays: false });
  });

  it('a negative limit counts as 0', () => {
    expect(classifyDueDateChange(before, moved(d(2026, 11, 11), d(2026, 12, 10)), -5).withinFreeDays).toBe(false);
  });
});

describe('rebaseDueDateChange — approval re-validates against the current file', () => {
  const requested = [
    { sourceInstallmentId: 'a', dueDate: d(2026, 12, 1) },
    { sourceInstallmentId: 'b', dueDate: d(2027, 1, 1) },
  ];

  it('drops the changes for lines paid in full since the request and reschedules the rest', () => {
    const current = [line('b', 2, d(2026, 12, 10), 100n), line('c', 3, d(2027, 1, 10), 100n)];
    const r = rebaseDueDateChange(current, requested, TODAY);
    expect(r.ok && r.value.dropped).toEqual(['a']);
    expect(r.ok && r.value.lines.map((l) => [l.seq, l.dueDate])).toEqual([
      [2, d(2027, 1, 1)],
      [3, d(2027, 1, 10)],
    ]);
  });

  it('a line partly paid since keeps its new date for the smaller remainder', () => {
    const current = [line('a', 1, d(2026, 11, 10), 40n), line('b', 2, d(2026, 12, 10), 100n)];
    const r = rebaseDueDateChange(current, requested, TODAY);
    expect(r.ok && r.value.lines).toEqual([line('a', 1, d(2026, 12, 1), 40n), line('b', 2, d(2027, 1, 1), 100n)]);
  });

  it('nothing it names is open any more → NO_CHANGE (stale); a requested date now in the past → DUE_DATE_IN_PAST', () => {
    expect(code(rebaseDueDateChange([line('c', 3, d(2027, 1, 10), 100n)], requested, TODAY))).toBe('NO_CHANGE');
    expect(code(rebaseDueDateChange([line('a', 1, d(2026, 11, 10), 100n)], requested, d(2026, 12, 2)))).toBe('DUE_DATE_IN_PAST');
  });
});

describe('reduceLines — borç azaltma', () => {
  const lines = [line('a', 1, d(2026, 11, 10), 10_000_00n), line('b', 2, d(2026, 12, 10), 10_000_00n), line('c', 3, d(2027, 1, 10), 10_000_00n)];

  it('BACKWARD takes the last installment first, then backwards; a line reduced to zero is dropped', () => {
    const r = reduceLines(lines, 15_000_00n, 'BACKWARD');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.effects.map((e) => [e.seq, e.reduction, e.after])).toEqual([
      [1, 0n, 10_000_00n],
      [2, 5_000_00n, 5_000_00n],
      [3, 10_000_00n, 0n],
    ]);
    expect(r.value.lines.map((l) => [l.seq, l.amount])).toEqual([
      [1, 10_000_00n],
      [2, 5_000_00n],
    ]);
  });

  it('PROPORTIONAL: floor(X·aᵢ/T) per line, the kuruş left by rounding on the LAST line', () => {
    // 100 kuruş over three equal lines: 33 + 33 + (33 + 1).
    const r = reduceLines(lines, 100n, 'PROPORTIONAL');
    expect(r.ok && r.value.effects.map((e) => e.reduction)).toEqual([33n, 33n, 34n]);
    const uneven = reduceLines([line('a', 1, d(2026, 11, 10), 300n), line('b', 2, d(2026, 12, 10), 100n)], 200n, 'PROPORTIONAL');
    expect(uneven.ok && uneven.value.effects.map((e) => e.reduction)).toEqual([150n, 50n]);
    // 7 kuruş over 3 × 1000: 2 + 2 + (2 + 1).
    const odd = reduceLines([line('a', 1, TODAY, 1000n), line('b', 2, TODAY, 1000n), line('c', 3, TODAY, 1000n)], 7n, 'PROPORTIONAL');
    expect(odd.ok && odd.value.effects.map((e) => e.reduction)).toEqual([2n, 2n, 3n]);
  });

  it('PROPORTIONAL: a last line too small for the rounding remainder passes the rest backwards — never below zero', () => {
    // T = 1001, X = 1000: floors 998 + 0 + 0 = 998, 2 kuruş left; the last
    // line (1 kuruş) takes 1, the one before takes 1.
    const r = reduceLines([line('a', 1, TODAY, 999n), line('b', 2, TODAY, 1n), line('c', 3, TODAY, 1n)], 1000n, 'PROPORTIONAL');
    expect(r.ok && r.value.effects.map((e) => [e.reduction, e.after])).toEqual([
      [998n, 1n],
      [1n, 0n],
      [1n, 0n],
    ]);
    expect(r.ok && linesTotal(r.value.lines)).toBe(1n);
  });

  it('the whole open balance may be reduced: every line drops, the new version is empty', () => {
    for (const distribution of ['BACKWARD', 'PROPORTIONAL'] as const) {
      const r = reduceLines(lines, 30_000_00n, distribution);
      expect(r.ok && r.value.lines).toEqual([]);
      expect(r.ok && r.value.effects.every((e) => e.after === 0n)).toBe(true);
    }
  });

  it('refuses zero, a negative amount, more than the balance, and nothing open', () => {
    const c = (amount: bigint) => code(reduceLines(lines, amount, 'BACKWARD'));
    expect(c(0n)).toBe('REDUCTION_NOT_POSITIVE');
    expect(c(-1n)).toBe('REDUCTION_NOT_POSITIVE');
    expect(c(30_000_01n)).toBe('REDUCTION_EXCEEDS_BALANCE');
    expect(code(reduceLines([], 1n, 'BACKWARD'))).toBe('NOTHING_OPEN');
  });

  it('keeps each surviving line on its own date and seq', () => {
    const r = reduceLines(lines, 1n, 'BACKWARD');
    expect(r.ok && r.value.lines).toEqual([lines[0], lines[1], line('c', 3, d(2027, 1, 10), 9_999_99n)]);
  });
});

describe('writeOffLines — borç silme', () => {
  it('writes off the whole open balance; the new version is empty', () => {
    const r = writeOffLines([line('a', 1, TODAY, 150n), line('b', 2, TODAY, 250n)]);
    expect(r.ok && r.value).toEqual({ amount: 400n, lines: [] });
  });

  it('nothing open → NOTHING_OPEN', () => {
    expect(code(writeOffLines([]))).toBe('NOTHING_OPEN');
  });
});

describe('reinstateLines — a collection on a superseded version is cancelled (COLLECTION_REVERSAL)', () => {
  it('adds the amount to the same installment (by seq) when it is still open; it keeps its current due date', () => {
    const current = [line('b2', 2, d(2027, 1, 10), 400n), line('c2', 3, d(2027, 2, 10), 1000n)];
    const r = reinstateLines(current, [{ sourceInstallmentId: 'b1', seq: 2, originalDueDate: d(2026, 12, 10), amount: 600n }], TODAY);
    expect(r).toEqual([line('b2', 2, d(2027, 1, 10), 1000n), line('c2', 3, d(2027, 2, 10), 1000n)]);
  });

  it('a fully paid (no longer present) installment comes back as its own line, due today …', () => {
    const current = [line('c2', 3, d(2027, 2, 10), 1000n)];
    const r = reinstateLines(current, [{ sourceInstallmentId: 'a1', seq: 1, originalDueDate: d(2026, 10, 10), amount: 1000n }], TODAY);
    expect(r).toEqual([line('a1', 1, TODAY, 1000n), line('c2', 3, d(2027, 2, 10), 1000n)]);
  });

  it('… or on its original due date when that is later than today', () => {
    const r = reinstateLines([], [{ sourceInstallmentId: 'a1', seq: 1, originalDueDate: d(2026, 12, 10), amount: 500n }], TODAY);
    expect(r).toEqual([line('a1', 1, d(2026, 12, 10), 500n)]);
  });

  it('Σ new = Σ current + Σ reinstated exactly; zero amounts add nothing', () => {
    const current = [line('b2', 2, d(2027, 1, 10), 400n)];
    const reinstated = [
      { sourceInstallmentId: 'a1', seq: 1, originalDueDate: d(2026, 10, 10), amount: 700n },
      { sourceInstallmentId: 'b1', seq: 2, originalDueDate: d(2026, 11, 10), amount: 300n },
      { sourceInstallmentId: 'z1', seq: 9, originalDueDate: d(2026, 11, 10), amount: 0n },
    ];
    const r = reinstateLines(current, reinstated, TODAY);
    expect(linesTotal(r)).toBe(1400n);
    expect(r.map((l) => l.seq)).toEqual([1, 2]);
  });
});

describe('changeTotals — the preview equality check', () => {
  const old = [line('a', 1, TODAY, 100n), line('b', 2, TODAY, 200n)];
  it('a vade change keeps the total', () => {
    expect(changeTotals(old, old, 0n)).toEqual({ oldTotal: 300n, newTotal: 300n, difference: 0n, totalsMatch: true });
  });
  it('a reduction / write-off lowers it by exactly the amount', () => {
    expect(changeTotals(old, [line('a', 1, TODAY, 100n), line('b', 2, TODAY, 150n)], 50n).totalsMatch).toBe(true);
    expect(changeTotals(old, [], 300n)).toEqual({ oldTotal: 300n, newTotal: 0n, difference: 300n, totalsMatch: true });
  });
  it('anything else does not match', () => {
    expect(changeTotals(old, [line('a', 1, TODAY, 100n)], 0n).totalsMatch).toBe(false);
    expect(changeTotals(old, old, 1n).totalsMatch).toBe(false);
  });
});

// ── Properties ──────────────────────────────────────────────────────────────

const dateArb = fc.record({ year: fc.integer({ min: 2026, max: 2028 }), month: fc.integer({ min: 1, max: 12 }), day: fc.integer({ min: 1, max: 28 }) });

const installmentsArb: fc.Arbitrary<CarryForwardInstallment[]> = fc
  .array(
    fc
      .record({ dueDate: dateArb, amount: fc.bigInt({ min: 1n, max: 5_000_000n }), cancelled: fc.boolean() })
      .chain((p) => fc.bigInt({ min: 0n, max: p.amount }).map((paidAmount) => ({ ...p, paidAmount }))),
    { minLength: 1, maxLength: 10 },
  )
  .map((items) =>
    // Ascending dates in seq order, as plans are generated (CUSTOM is validated ascending).
    [...items]
      .sort((a, b) => a.dueDate.year - b.dueDate.year || a.dueDate.month - b.dueDate.month || a.dueDate.day - b.dueDate.day)
      .map((item, i) => ({ ...item, id: `i${i}`, seq: i + 1 })),
  );

const openTotal = (installments: readonly CarryForwardInstallment[]): bigint =>
  installments.filter((i) => !i.cancelled).reduce((s, i) => s + (i.amount - i.paidAmount), 0n);

const PAST = d(2020, 1, 1);

describe('properties — generalised INV-1 holds on every result', () => {
  it('openLines: Σ lines = open balance; every line positive; seqs unique and ascending', () => {
    fc.assert(
      fc.property(installmentsArb, (installments) => {
        const lines = openLines(installments);
        expect(linesTotal(lines)).toBe(openTotal(installments));
        expect(lines.every((l) => l.amount > 0n)).toBe(true);
        lines.forEach((l, i) => {
          const prev = lines[i - 1];
          if (prev) expect(l.seq).toBeGreaterThan(prev.seq);
        });
      }),
    );
  });

  it('rescheduleLines never moves money: same lines, same amounts, same Σ (totalsMatch with 0 removed)', () => {
    fc.assert(
      fc.property(installmentsArb, fc.constantFrom('DAYS' as const, 'MONTHS' as const), fc.integer({ min: 1, max: 24 }), (installments, unit, amount) => {
        const lines = openLines(installments);
        const r = rescheduleLines(lines, shiftDueDates(lines, unit, amount), PAST);
        if (lines.length === 0) {
          expect(r.ok).toBe(false);
          return;
        }
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.value.map((l) => [l.sourceInstallmentId, l.amount])).toEqual(lines.map((l) => [l.sourceInstallmentId, l.amount]));
        expect(changeTotals(lines, r.value, 0n).totalsMatch).toBe(true);
        // A shift forward always postpones: never within a 0-day limit.
        expect(classifyDueDateChange(lines, r.value, 0).withinFreeDays).toBe(false);
      }),
    );
  });

  it('reduceLines (both distributions, X in [1, T]): Σ new = T − X exactly, no line negative or grown, Σ effects = X', () => {
    fc.assert(
      fc.property(installmentsArb, fc.constantFrom('BACKWARD' as const, 'PROPORTIONAL' as const), fc.double({ min: 0, max: 1, noNaN: true }), (installments, distribution, f) => {
        const lines = openLines(installments);
        const total = linesTotal(lines);
        if (total < 1n) return;
        const x = 1n + (BigInt(Math.floor(f * 1_000_000)) * (total - 1n)) / 1_000_000n; // [1, T]
        const r = reduceLines(lines, x, distribution);
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(linesTotal(r.value.lines)).toBe(total - x);
        expect(changeTotals(lines, r.value.lines, x).totalsMatch).toBe(true);
        expect(r.value.effects.reduce((s, e) => s + e.reduction, 0n)).toBe(x);
        for (const e of r.value.effects) expect(e.reduction >= 0n && e.after >= 0n && e.after <= e.before).toBe(true);
        expect(r.value.lines.every((l) => l.amount > 0n)).toBe(true);
        if (distribution === 'BACKWARD') {
          const touched = r.value.effects.findIndex((e) => e.reduction > 0n);
          r.value.effects.forEach((e, i) => {
            if (i < touched) expect(e.reduction).toBe(0n);
            if (i > touched) expect(e.after).toBe(0n);
          });
        }
      }),
    );
  });

  it('PROPORTIONAL: every line but the rounding receivers gets exactly floor(X·aᵢ/T)', () => {
    fc.assert(
      fc.property(installmentsArb, fc.double({ min: 0, max: 1, noNaN: true }), (installments, f) => {
        const lines = openLines(installments);
        const total = linesTotal(lines);
        if (total < 1n) return;
        const x = 1n + (BigInt(Math.floor(f * 1_000_000)) * (total - 1n)) / 1_000_000n;
        const r = reduceLines(lines, x, 'PROPORTIONAL');
        if (!r.ok) throw new Error(r.error.code);
        const extra = r.value.effects.map((e) => e.reduction - (x * e.before) / total);
        expect(extra.every((k) => k >= 0n)).toBe(true);
        expect(extra.reduce((s, k) => s + k, 0n)).toBeLessThan(BigInt(lines.length));
      }),
    );
  });

  it('writeOffLines + reinstateLines: Σ removed then Σ added back equals the original', () => {
    fc.assert(
      fc.property(installmentsArb, (installments) => {
        const lines = openLines(installments);
        const w = writeOffLines(lines);
        if (lines.length === 0) {
          expect(w.ok).toBe(false);
          return;
        }
        if (!w.ok) throw new Error(w.error.code);
        expect(w.value.amount).toBe(linesTotal(lines));
        expect(changeTotals(lines, w.value.lines, w.value.amount).totalsMatch).toBe(true);
        const back = reinstateLines(
          [],
          lines.map((l) => ({ sourceInstallmentId: l.sourceInstallmentId, seq: l.seq, originalDueDate: l.dueDate, amount: l.amount })),
          TODAY,
        );
        expect(linesTotal(back)).toBe(linesTotal(lines));
      }),
    );
  });

  it('the paid history is never touched: Σ paid (old version) + Σ new + X = Σ amounts', () => {
    fc.assert(
      fc.property(installmentsArb, (installments) => {
        const live = installments.filter((i) => !i.cancelled);
        const paid = live.reduce((s, i) => s + i.paidAmount, 0n);
        const amounts = live.reduce((s, i) => s + i.amount, 0n);
        const lines = openLines(installments);
        const total = linesTotal(lines);
        if (total < 1n) {
          expect(paid + total).toBe(amounts);
          return;
        }
        const r = reduceLines(lines, 1n, 'BACKWARD');
        expect(r.ok && paid + linesTotal(r.value.lines) + 1n).toBe(amounts);
      }),
    );
  });
});
