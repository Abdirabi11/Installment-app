import { describe, expect, it } from 'vitest';

import type { LocalDate } from '../src/schedule/localDate.js';
import { carryForward, type CarryForwardInstallment } from '../src/state/carryForward.js';
import { deriveInstallmentStatus } from '../src/state/installment.js';

const d = (year: number, month: number, day: number): LocalDate => ({ year, month, day });
const TL = (lira: number): bigint => BigInt(lira) * 100n;

// A monthly plan: installment n due on the 10th of month n (2026).
const plan = (rows: readonly [amount: number, paid: number][], cancelled: readonly number[] = []): CarryForwardInstallment[] =>
  rows.map(([amount, paid], idx) => ({
    id: `i${idx + 1}`,
    seq: idx + 1,
    dueDate: d(2026, idx + 1, 10),
    amount: TL(amount),
    paidAmount: TL(paid),
    cancelled: cancelled.includes(idx + 1),
  }));

const entry = (map: ReturnType<typeof carryForward>, id: string) => {
  const e = map.get(id);
  if (!e) throw new Error(`no entry for ${id}`);
  return e;
};

describe('carryForward — the client example', () => {
  it('20.000 due, 18.000 paid: 2.000 moves to #2, which reads 22.000, due on #2’s date', () => {
    const cf = carryForward(plan([[20_000, 18_000], [20_000, 0], [20_000, 0]]));
    expect(entry(cf, 'i1')).toEqual({ effectiveDueDate: d(2026, 2, 10), carriedToId: 'i2', carriedToSeq: 2, carriedOut: TL(2_000), carriedIn: 0n });
    expect(entry(cf, 'i2')).toEqual({ effectiveDueDate: d(2026, 2, 10), carriedToId: null, carriedToSeq: null, carriedOut: 0n, carriedIn: TL(2_000) });
    expect(entry(cf, 'i3')).toEqual({ effectiveDueDate: d(2026, 3, 10), carriedToId: null, carriedToSeq: null, carriedOut: 0n, carriedIn: 0n });
  });

  it('the carried remainder is not overdue until #2 is', () => {
    const cf = carryForward(plan([[20_000, 18_000], [20_000, 0]]));
    const status = (today: LocalDate) =>
      deriveInstallmentStatus({
        amount: TL(20_000),
        paidAmount: TL(18_000),
        dueDate: entry(cf, 'i1').effectiveDueDate,
        firstAllocationDate: d(2026, 1, 10),
        today,
        cancelled: false,
      });
    expect(status(d(2026, 1, 11))).toBe('PARTIAL'); // past #1's own date
    expect(status(d(2026, 2, 10))).toBe('PARTIAL');
    expect(status(d(2026, 2, 11))).toBe('PARTIAL_OVERDUE'); // past #2's date
  });

  it('paying the next 22.000 (AUTO fills #1 first) leaves nothing carried', () => {
    const cf = carryForward(plan([[20_000, 20_000], [20_000, 20_000], [20_000, 0]]));
    for (const id of ['i1', 'i2', 'i3']) {
      expect(entry(cf, id).carriedOut).toBe(0n);
      expect(entry(cf, id).carriedIn).toBe(0n);
    }
    expect(entry(cf, 'i1').effectiveDueDate).toEqual(d(2026, 1, 10));
  });

  it('paying 21.000 next: #1 closes, #2 is now 1.000 short and carries it to #3', () => {
    const cf = carryForward(plan([[20_000, 20_000], [20_000, 19_000], [20_000, 0]]));
    expect(entry(cf, 'i2')).toMatchObject({ carriedToId: 'i3', carriedOut: TL(1_000), effectiveDueDate: d(2026, 3, 10) });
    expect(entry(cf, 'i3').carriedIn).toBe(TL(1_000));
  });
});

describe('carryForward — what does not carry', () => {
  it('an untouched installment is simply overdue, never carried', () => {
    const cf = carryForward(plan([[20_000, 0], [20_000, 0]]));
    expect(entry(cf, 'i1')).toMatchObject({ carriedToId: null, carriedOut: 0n, effectiveDueDate: d(2026, 1, 10) });
    expect(entry(cf, 'i2').carriedIn).toBe(0n);
  });

  it('the last installment owed keeps its own date — there is nothing to carry to', () => {
    const cf = carryForward(plan([[20_000, 20_000], [20_000, 15_000]]));
    expect(entry(cf, 'i2')).toMatchObject({ carriedToId: null, carriedOut: 0n, effectiveDueDate: d(2026, 2, 10) });
  });

  it('a later installment paid in full (targeted) is not a target; with nothing open after, no carry', () => {
    const cf = carryForward(plan([[20_000, 18_000], [20_000, 20_000]]));
    expect(entry(cf, 'i1')).toMatchObject({ carriedToId: null, effectiveDueDate: d(2026, 1, 10) });
  });

  it('cancelled installments take no part and keep their own date', () => {
    const cf = carryForward(plan([[20_000, 18_000], [20_000, 0], [20_000, 0]], [2]));
    expect(entry(cf, 'i1')).toMatchObject({ carriedToId: 'i3', effectiveDueDate: d(2026, 3, 10) });
    expect(entry(cf, 'i2')).toEqual({ effectiveDueDate: d(2026, 2, 10), carriedToId: null, carriedToSeq: null, carriedOut: 0n, carriedIn: 0n });
  });

  it('an empty plan yields nothing', () => {
    expect(carryForward([]).size).toBe(0);
  });
});

describe('carryForward — chains (targeted / manual allocations)', () => {
  it('skips a fully paid installment to reach the next open one', () => {
    const cf = carryForward(plan([[20_000, 18_000], [20_000, 20_000], [20_000, 0]]));
    expect(entry(cf, 'i1')).toMatchObject({ carriedToId: 'i3', carriedToSeq: 3, effectiveDueDate: d(2026, 3, 10) });
    expect(entry(cf, 'i2').carriedIn).toBe(0n);
    expect(entry(cf, 'i3').carriedIn).toBe(TL(2_000));
  });

  it('two partly paid installments in a row both carry to the next untouched one', () => {
    const cf = carryForward(plan([[20_000, 18_000], [20_000, 5_000], [20_000, 0], [20_000, 0]]));
    expect(entry(cf, 'i1')).toMatchObject({ carriedToId: 'i3', carriedOut: TL(2_000) });
    expect(entry(cf, 'i2')).toMatchObject({ carriedToId: 'i3', carriedOut: TL(15_000) });
    expect(entry(cf, 'i3').carriedIn).toBe(TL(17_000));
    expect(entry(cf, 'i4').carriedIn).toBe(0n);
  });

  it('with only partly paid installments after it, carries to the last one owed', () => {
    const cf = carryForward(plan([[20_000, 18_000], [20_000, 5_000], [20_000, 1_000]]));
    expect(entry(cf, 'i1')).toMatchObject({ carriedToId: 'i3', effectiveDueDate: d(2026, 3, 10) });
    expect(entry(cf, 'i2')).toMatchObject({ carriedToId: 'i3' });
    expect(entry(cf, 'i3')).toMatchObject({ carriedToId: null, carriedIn: TL(17_000), effectiveDueDate: d(2026, 3, 10) });
  });

  it('orders by (dueDate, seq) — the allocation order — not by array order', () => {
    const rows = plan([[20_000, 0], [20_000, 18_000]]);
    // seq 2 falls due first.
    const shuffled: CarryForwardInstallment[] = [
      { ...rows[0]!, dueDate: d(2026, 3, 10) },
      { ...rows[1]!, dueDate: d(2026, 1, 10) },
    ];
    const cf = carryForward(shuffled);
    expect(entry(cf, 'i2')).toMatchObject({ carriedToId: 'i1', effectiveDueDate: d(2026, 3, 10) });
  });
});

describe('carryForward — invariants', () => {
  // Deterministic pseudo-random plans (no Math.random in domain tests).
  const lcg = (seed: number) => () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };

  it('never creates or loses money: Σ carriedOut = Σ carriedIn, and the open total is unchanged', () => {
    const rand = lcg(42);
    for (let run = 0; run < 500; run++) {
      const n = 1 + Math.floor(rand() * 12);
      const rows: [number, number][] = Array.from({ length: n }, () => {
        const amount = 1 + Math.floor(rand() * 50_000);
        const r = rand();
        const paid = r < 0.4 ? 0 : r < 0.7 ? amount : Math.floor(rand() * amount);
        return [amount, paid];
      });
      const cancelled = rows.map((_, i) => i + 1).filter(() => rand() < 0.1);
      const insts = plan(rows, cancelled);
      const cf = carryForward(insts);
      expect(cf.size).toBe(insts.length);

      let out = 0n;
      let inn = 0n;
      let openOwn = 0n;
      let openEffective = 0n;
      for (const i of insts) {
        const e = entry(cf, i.id);
        out += e.carriedOut;
        inn += e.carriedIn;
        if (!i.cancelled) {
          openOwn += i.amount - i.paidAmount;
          openEffective += i.amount - i.paidAmount - e.carriedOut + e.carriedIn;
        }
        // A carry only ever moves a remainder later, never earlier.
        expect(e.effectiveDueDate.year * 10_000 + e.effectiveDueDate.month * 100 + e.effectiveDueDate.day).toBeGreaterThanOrEqual(
          i.dueDate.year * 10_000 + i.dueDate.month * 100 + i.dueDate.day,
        );
        if (e.carriedOut > 0n) expect(i.paidAmount).toBeGreaterThan(0n);
      }
      expect(out).toBe(inn);
      expect(openEffective).toBe(openOwn);
    }
  });
});
