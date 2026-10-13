import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  monthOutlookWindow,
  rankBranches,
  rankPersonnel,
  ratioBps,
  splitByReceivableType,
  splitPortfolio,
  trailingMonths,
  yearMonthKey,
  type BranchPerformance,
} from '../src/executive/executive.js';

describe('ratioBps', () => {
  it('floors to whole basis points', () => {
    expect(ratioBps(1n, 3n)).toBe(3333);
    expect(ratioBps(2n, 3n)).toBe(6666);
    expect(ratioBps(50n, 100n)).toBe(5000);
    expect(ratioBps(100n, 100n)).toBe(10000);
    expect(ratioBps(0n, 100n)).toBe(0);
  });

  it('is exact for kuruş amounts far beyond Number.MAX_SAFE_INTEGER', () => {
    const whole = 10n ** 20n; // 1e18 TL in kuruş
    expect(ratioBps(whole / 4n, whole)).toBe(2500);
    expect(ratioBps(whole - 1n, whole)).toBe(9999);
  });

  it('returns null (no data) when the denominator is zero — never 0% or 100%', () => {
    expect(ratioBps(0n, 0n)).toBeNull();
  });

  it('refuses negative inputs', () => {
    expect(() => ratioBps(-1n, 10n)).toThrow(RangeError);
    expect(() => ratioBps(1n, -10n)).toThrow(RangeError);
  });

  it('property: 0 ≤ bps ≤ 10000 whenever part ≤ whole, and bps·whole ≤ part·10000 < (bps+1)·whole', () => {
    fc.assert(
      fc.property(fc.bigInt({ min: 1n, max: 10n ** 18n }), fc.bigInt({ min: 0n, max: 10n ** 18n }), (whole, raw) => {
        const part = raw % (whole + 1n);
        const bps = ratioBps(part, whole);
        expect(bps).not.toBeNull();
        const b = BigInt(bps as number);
        expect(b >= 0n && b <= 10000n).toBe(true);
        expect(b * whole <= part * 10000n && part * 10000n < (b + 1n) * whole).toBe(true);
      }),
    );
  });
});

describe('splitPortfolio', () => {
  it('settled = total − (not yet due + overdue)', () => {
    expect(splitPortfolio({ totalDebt: 100_000n, notYetDue: 50_000n, overdue: 20_000n })).toEqual({ settled: 30_000n, outstanding: 70_000n });
  });

  it('a fully paid portfolio is all settled; an untouched one has nothing settled', () => {
    expect(splitPortfolio({ totalDebt: 5_000n, notYetDue: 0n, overdue: 0n })).toEqual({ settled: 5_000n, outstanding: 0n });
    expect(splitPortfolio({ totalDebt: 5_000n, notYetDue: 3_000n, overdue: 2_000n })).toEqual({ settled: 0n, outstanding: 5_000n });
    expect(splitPortfolio({ totalDebt: 0n, notYetDue: 0n, overdue: 0n })).toEqual({ settled: 0n, outstanding: 0n });
  });

  it('refuses to clamp an INV-1 violation (outstanding above total debt)', () => {
    expect(() => splitPortfolio({ totalDebt: 100n, notYetDue: 80n, overdue: 21n })).toThrow(/INV-1/);
  });

  it('refuses negative amounts', () => {
    expect(() => splitPortfolio({ totalDebt: -1n, notYetDue: 0n, overdue: 0n })).toThrow(RangeError);
    expect(() => splitPortfolio({ totalDebt: 10n, notYetDue: -1n, overdue: 0n })).toThrow(RangeError);
    expect(() => splitPortfolio({ totalDebt: 10n, notYetDue: 0n, overdue: -1n })).toThrow(RangeError);
  });

  it('property: the three parts always sum back to the total exactly', () => {
    fc.assert(
      fc.property(fc.bigInt({ min: 0n, max: 10n ** 16n }), fc.bigInt({ min: 0n, max: 10n ** 16n }), fc.bigInt({ min: 0n, max: 10n ** 16n }), (a, b, c) => {
        const totalDebt = a + b + c;
        const { settled, outstanding } = splitPortfolio({ totalDebt, notYetDue: b, overdue: c });
        expect(settled + b + c).toBe(totalDebt);
        expect(outstanding).toBe(b + c);
        expect(settled).toBe(a);
      }),
    );
  });
});

describe('rankBranches', () => {
  const row = (branchId: string, branchName: string, periodCollectionBps: number | null, overdueShareBps: number | null): BranchPerformance => ({
    branchId,
    branchName,
    periodCollectionBps,
    overdueShareBps,
  });

  it('ranks by period collection rate, best first', () => {
    const ranked = rankBranches([row('a', 'Ankara', 6000, 1000), row('b', 'İzmir', 9000, 5000), row('c', 'Bursa', 7500, 0)]);
    expect(ranked.map((r) => [r.branchId, r.rank])).toEqual([
      ['b', 1],
      ['c', 2],
      ['a', 3],
    ]);
  });

  it('breaks a tie with the smaller overdue share', () => {
    const ranked = rankBranches([row('a', 'Ankara', 8000, 3000), row('b', 'Bursa', 8000, 1000)]);
    expect(ranked.map((r) => r.branchId)).toEqual(['b', 'a']);
  });

  it('puts "no data" (null) last on either key', () => {
    const ranked = rankBranches([row('n', 'Ankara', null, 0), row('x', 'Bursa', 0, 9000), row('y', 'Çorum', 0, null)]);
    expect(ranked.map((r) => r.branchId)).toEqual(['x', 'y', 'n']);
  });

  it('falls back to Turkish name order, then id, so the result never depends on input order', () => {
    const rows = [row('2', 'Çankaya', 5000, 5000), row('1', 'Cihangir', 5000, 5000), row('3', 'Çankaya', 5000, 5000)];
    const expected = ['1', '2', '3']; // C < Ç in Turkish; equal names by id
    expect(rankBranches(rows).map((r) => r.branchId)).toEqual(expected);
    expect(rankBranches([...rows].reverse()).map((r) => r.branchId)).toEqual(expected);
  });

  it('does not mutate its input and keeps the extra fields', () => {
    const rows = [{ ...row('a', 'A', 1, 1), extra: 'x' }, { ...row('b', 'B', 2, 1), extra: 'y' }];
    const snapshot = JSON.stringify(rows);
    const ranked = rankBranches(rows);
    expect(JSON.stringify(rows)).toBe(snapshot);
    expect(ranked[0]).toMatchObject({ branchId: 'b', extra: 'y', rank: 1 });
  });

  it('handles an empty list', () => {
    expect(rankBranches([])).toEqual([]);
  });
});

describe('trailingMonths', () => {
  it('lists the months ending with asOf’s month, oldest first, across a year boundary', () => {
    expect(trailingMonths({ year: 2026, month: 2, day: 28 }, 4).map(yearMonthKey)).toEqual(['2025-11', '2025-12', '2026-01', '2026-02']);
  });

  it('a single month is the current one', () => {
    expect(trailingMonths({ year: 2026, month: 9, day: 29 }, 1)).toEqual([{ year: 2026, month: 9 }]);
  });

  it('twelve months back from January', () => {
    const months = trailingMonths({ year: 2026, month: 1, day: 1 }, 12).map(yearMonthKey);
    expect(months[0]).toBe('2025-02');
    expect(months[11]).toBe('2026-01');
    expect(new Set(months).size).toBe(12);
  });

  it('rejects a non-positive or fractional count', () => {
    expect(() => trailingMonths({ year: 2026, month: 1, day: 1 }, 0)).toThrow(RangeError);
    expect(() => trailingMonths({ year: 2026, month: 1, day: 1 }, 1.5)).toThrow(RangeError);
  });
});

describe('rankPersonnel', () => {
  const p = (staffId: string, name: string, collected: bigint, active: number, overdue: number) => ({ staffId, name, collectedInPeriod: collected, activeFiles: active, overdueFiles: overdue });

  it('most cash first; the overdue rate breaks a tie, lower first', () => {
    const ranked = rankPersonnel([p('a', 'Ayşe', 100n, 10, 5), p('b', 'Burak', 300n, 10, 9), p('c', 'Cem', 100n, 10, 1)]);
    expect(ranked.map((r) => [r.staffId, r.rank])).toEqual([
      ['b', 1],
      ['c', 2],
      ['a', 3],
    ]);
  });

  it('overdue rate in floored basis points; null with no active files, and that ranks last among equals', () => {
    const ranked = rankPersonnel([p('x', 'X', 0n, 0, 0), p('y', 'Y', 0n, 3, 1)]);
    expect(ranked[0]).toMatchObject({ staffId: 'y', overdueRateBps: 3333, rank: 1 });
    expect(ranked[1]).toMatchObject({ staffId: 'x', overdueRateBps: null, rank: 2 });
  });

  it('then Turkish name order, then id', () => {
    const ranked = rankPersonnel([p('2', 'Şule', 0n, 1, 0), p('1', 'Sena', 0n, 1, 0), p('4', 'Can', 0n, 1, 0), p('3', 'Can', 0n, 1, 0)]);
    expect(ranked.map((r) => r.staffId)).toEqual(['3', '4', '1', '2']);
  });

  it('compares kuruş exactly beyond Number.MAX_SAFE_INTEGER', () => {
    const big = 10n ** 20n;
    expect(rankPersonnel([p('a', 'A', big, 0, 0), p('b', 'B', big + 1n, 0, 0)])[0]?.staffId).toBe('b');
  });

  it('is a total order: the result does not depend on input order', () => {
    const row = fc.record({
      staffId: fc.uuid(),
      name: fc.constantFrom('Ayşe', 'Ali', 'Çağrı', 'Zeynep'),
      collectedInPeriod: fc.bigInt({ min: 0n, max: 10n ** 12n }),
      activeFiles: fc.integer({ min: 0, max: 50 }),
    }).chain((r) => fc.integer({ min: 0, max: r.activeFiles }).map((overdueFiles) => ({ ...r, overdueFiles })));
    fc.assert(
      fc.property(fc.uniqueArray(row, { selector: (r) => r.staffId, maxLength: 12 }), (rows) => {
        const ids = rankPersonnel(rows).map((r) => r.staffId);
        expect(rankPersonnel([...rows].reverse()).map((r) => r.staffId)).toEqual(ids);
      }),
    );
  });

  it('refuses more overdue files than active ones', () => {
    expect(() => rankPersonnel([p('a', 'A', 0n, 1, 2)])).toThrow(RangeError);
  });
});

describe('monthOutlookWindow', () => {
  it('this month from the 1st to today, and the whole of next month', () => {
    expect(monthOutlookWindow({ year: 2026, month: 10, day: 12 })).toEqual({
      monthStart: { year: 2026, month: 10, day: 1 },
      today: { year: 2026, month: 10, day: 12 },
      nextMonthStart: { year: 2026, month: 11, day: 1 },
      nextMonthEnd: { year: 2026, month: 11, day: 30 },
    });
  });

  it('December rolls into January of the next year', () => {
    const w = monthOutlookWindow({ year: 2026, month: 12, day: 31 });
    expect(w.nextMonthStart).toEqual({ year: 2027, month: 1, day: 1 });
    expect(w.nextMonthEnd).toEqual({ year: 2027, month: 1, day: 31 });
  });

  it('next month ends on its real last day, leap Februaries included', () => {
    expect(monthOutlookWindow({ year: 2028, month: 1, day: 31 }).nextMonthEnd).toEqual({ year: 2028, month: 2, day: 29 });
    expect(monthOutlookWindow({ year: 2027, month: 1, day: 31 }).nextMonthEnd).toEqual({ year: 2027, month: 2, day: 28 });
  });

  it('on the 1st, this month is just today', () => {
    const w = monthOutlookWindow({ year: 2026, month: 3, day: 1 });
    expect(w.monthStart).toEqual(w.today);
  });

  it('property: next month always starts the day after this month ends, and the windows never overlap', () => {
    fc.assert(
      fc.property(fc.integer({ min: 2000, max: 2100 }), fc.integer({ min: 1, max: 12 }), fc.integer({ min: 1, max: 28 }), (year, month, day) => {
        const w = monthOutlookWindow({ year, month, day });
        const lastOfThis = Date.UTC(year, month, 0);
        expect(Date.UTC(w.nextMonthStart.year, w.nextMonthStart.month - 1, 1) - lastOfThis).toBe(86_400_000);
        expect(Date.UTC(w.nextMonthEnd.year, w.nextMonthEnd.month, 0)).toBe(Date.UTC(w.nextMonthEnd.year, w.nextMonthEnd.month - 1, w.nextMonthEnd.day));
      }),
    );
  });
});

describe('splitByReceivableType', () => {
  const totals = { activeFileCount: 5, totalDebt: 1_000_000n, outstanding: 600_000n };

  it('keeps each slice and adds its share of the open balance', () => {
    const out = splitByReceivableType(
      [
        { type: 'TEDAVI', activeFileCount: 3, totalDebt: 400_000n, outstanding: 150_000n },
        { type: 'ORTODONTI', activeFileCount: 2, totalDebt: 600_000n, outstanding: 450_000n },
      ],
      totals,
    );
    expect(out.map((s) => [s.type, s.outstandingShareBps])).toEqual([
      ['TEDAVI', 2500],
      ['ORTODONTI', 7500],
    ]);
    expect(out[1]).toMatchObject({ activeFileCount: 2, totalDebt: 600_000n, outstanding: 450_000n });
  });

  it('nothing open: shares are null, not a fake 0% / 100%', () => {
    const out = splitByReceivableType(
      [
        { type: 'TEDAVI', activeFileCount: 0, totalDebt: 0n, outstanding: 0n },
        { type: 'ORTODONTI', activeFileCount: 0, totalDebt: 0n, outstanding: 0n },
      ],
      { activeFileCount: 0, totalDebt: 0n, outstanding: 0n },
    );
    expect(out.map((s) => s.outstandingShareBps)).toEqual([null, null]);
  });

  it('slices that do not add up to the portfolio throw (a type the query missed)', () => {
    const slices = [
      { type: 'TEDAVI', activeFileCount: 3, totalDebt: 400_000n, outstanding: 150_000n },
      { type: 'ORTODONTI', activeFileCount: 1, totalDebt: 500_000n, outstanding: 400_000n },
    ];
    expect(() => splitByReceivableType(slices, totals)).toThrow(RangeError);
    expect(() => splitByReceivableType([{ type: 'TEDAVI', activeFileCount: 5, totalDebt: 1_000_000n, outstanding: 600_001n }], totals)).toThrow(/do not add up/);
  });

  it('a negative figure throws', () => {
    expect(() =>
      splitByReceivableType([{ type: 'TEDAVI', activeFileCount: 5, totalDebt: 1_000_000n, outstanding: -1n }], totals),
    ).toThrow(/negative/);
  });

  it('property: shares never exceed 100% in total, and slices always add up', () => {
    fc.assert(
      fc.property(fc.bigInt({ min: 0n, max: 10n ** 12n }), fc.bigInt({ min: 0n, max: 10n ** 12n }), (a, b) => {
        const out = splitByReceivableType(
          [
            { type: 'TEDAVI', activeFileCount: 1, totalDebt: a, outstanding: a },
            { type: 'ORTODONTI', activeFileCount: 1, totalDebt: b, outstanding: b },
          ],
          { activeFileCount: 2, totalDebt: a + b, outstanding: a + b },
        );
        const sum = out.reduce((acc, s) => acc + (s.outstandingShareBps ?? 0), 0);
        expect(sum).toBeLessThanOrEqual(10_000);
        if (a + b > 0n) expect(sum).toBeGreaterThanOrEqual(9_999);
      }),
    );
  });
});
