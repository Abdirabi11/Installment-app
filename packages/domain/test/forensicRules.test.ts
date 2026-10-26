import { forensicRuleHitSchema, type ForensicRuleHit } from '@alacak-takip/shared';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import type { ForensicCollectionInput, ForensicLedgerInput } from '../src/forensic/chains.js';
import {
  runForensicRules,
  type ForensicAdvanceInput,
  type ForensicInstallmentInput,
  type ForensicRuleInput,
} from '../src/forensic/rules.js';

const u = (n: number): string => `00000000-0000-4000-8000-${n.toString().padStart(12, '0')}`;
const FILE = u(900);
const OTHER_FILE = u(901);
const AGENT = u(800);
const MANAGER = u(801);
const INST = u(500);
const T0 = Date.UTC(2026, 9, 10, 9, 0, 0);
const MIN = 60_000;
const CONFIG = { repostWindowMinutes: 30 };

const collection = (n: number, over: Partial<ForensicCollectionInput> = {}): ForensicCollectionInput => ({
  id: u(n),
  fileId: FILE,
  amount: 100_000n,
  currency: 'TRY',
  paidAt: { year: 2026, month: 10, day: 10 },
  isDownPayment: false,
  createdAtMs: T0,
  createdById: AGENT,
  cancelledAtMs: null,
  cancelledById: null,
  replacesId: null,
  fundedByAdvanceId: null,
  allocations: [{ installmentId: INST, amount: over.amount ?? 100_000n, isReversal: false }],
  ...over,
});

// What cancelCollectionCore leaves behind on the collection: its original
// allocations plus their negated reversal rows.
const cancelled = (n: number, at: number, by: string, over: Partial<ForensicCollectionInput> = {}): ForensicCollectionInput => {
  const amount = over.amount ?? 100_000n;
  return collection(n, {
    cancelledAtMs: at,
    cancelledById: by,
    allocations: [
      { installmentId: INST, amount, isReversal: false },
      { installmentId: INST, amount: -amount, isReversal: true },
    ],
    ...over,
  });
};

const installment = (paidAmount: bigint, over: Partial<ForensicInstallmentInput> = {}): ForensicInstallmentInput => ({
  id: INST,
  amount: 500_000n,
  paidAmount,
  currency: 'TRY',
  ...over,
});

const advance = (n: number, over: Partial<ForensicAdvanceInput> = {}): ForensicAdvanceInput => ({
  id: u(n),
  amount: 20_000n,
  usedAmount: 0n,
  currency: 'TRY',
  sourceCollectionId: null,
  voided: false,
  ...over,
});

// The COLLECTION credit postCollectionCore books, and the REVERSAL
// cancelCollectionCore books against it.
const credit = (n: number, collectionId: string, amount = 100_000n): ForensicLedgerInput => ({
  id: u(n),
  entryType: 'COLLECTION',
  debit: 0n,
  credit: amount,
  currency: 'TRY',
  sourceType: 'Collection',
  sourceId: collectionId,
  reversesId: null,
});
const reversal = (n: number, of: ForensicLedgerInput): ForensicLedgerInput => ({
  ...of,
  id: u(n),
  entryType: 'REVERSAL',
  debit: of.credit,
  credit: of.debit,
  reversesId: of.id,
});

const run = (input: Partial<ForensicRuleInput>, config = CONFIG): ForensicRuleHit[] => {
  const hits = runForensicRules({ collections: [], installments: [], advances: [], ledger: [], ...input }, config);
  // Every hit is stored and shown to the model through the shared allowlist.
  for (const h of hits) forensicRuleHitSchema.parse(h);
  return hits;
};
const only = <R extends ForensicRuleHit['rule']>(hits: ForensicRuleHit[], rule: R) =>
  hits.filter((h): h is Extract<ForensicRuleHit, { rule: R }> => h.rule === rule);

// A clean §17 correction: original cancelled and its replacement posted in
// one transaction by the same user, linked by replacesId, books balanced.
const cleanCorrection = (): ForensicRuleInput => {
  const original = cancelled(1, T0 + 10 * MIN, AGENT);
  const repost = collection(2, { createdAtMs: T0 + 10 * MIN, replacesId: u(1) });
  const c1 = credit(10, u(1));
  return {
    collections: [original, repost],
    installments: [installment(100_000n)],
    advances: [],
    ledger: [c1, reversal(11, c1), credit(12, u(2))],
  };
};

describe('runForensicRules — a clean history', () => {
  it('finds nothing in a balanced correction', () => {
    expect(run(cleanCorrection())).toEqual([]);
  });

  it('finds nothing in an untouched posting', () => {
    expect(run({ collections: [collection(1)], installments: [installment(100_000n)], ledger: [credit(10, u(1))] })).toEqual([]);
  });

  it('refuses a negative or fractional window', () => {
    expect(() => run({}, { repostWindowMinutes: -1 })).toThrow(RangeError);
    expect(() => run({}, { repostWindowMinutes: 1.5 })).toThrow(RangeError);
  });
});

describe('(a) CANCEL_REPOST_SAME_USER', () => {
  const base = (repost: Partial<ForensicCollectionInput>, cancelBy = AGENT): Partial<ForensicRuleInput> => ({
    collections: [cancelled(1, T0 + 10 * MIN, cancelBy), collection(2, { createdAtMs: T0 + 25 * MIN, ...repost })],
  });

  it('flags a cancel and an unlinked re-post by the same user inside the window', () => {
    expect(only(run(base({ amount: 90_000n })), 'CANCEL_REPOST_SAME_USER')).toEqual([
      {
        rule: 'CANCEL_REPOST_SAME_USER',
        severity: 'WARNING',
        cancelledCollectionId: u(1),
        repostCollectionId: u(2),
        actorId: AGENT,
        minutesApart: 15,
        amountDelta: '-10000',
      },
    ]);
  });

  it('counts a re-post made just before the cancellation too', () => {
    const hits = only(run(base({ createdAtMs: T0 + 5 * MIN })), 'CANCEL_REPOST_SAME_USER');
    expect(hits.map((h) => h.minutesApart)).toEqual([5]);
  });

  it('includes the window edge and excludes one millisecond past it', () => {
    expect(only(run(base({ createdAtMs: T0 + 40 * MIN })), 'CANCEL_REPOST_SAME_USER')).toHaveLength(1);
    expect(only(run(base({ createdAtMs: T0 + 40 * MIN + 1 })), 'CANCEL_REPOST_SAME_USER')).toEqual([]);
  });

  it('never flags the formal correction of the cancelled collection', () => {
    expect(only(run(base({ replacesId: u(1) })), 'CANCEL_REPOST_SAME_USER')).toEqual([]);
  });

  it('ignores a re-post by someone else, on another file, or when nothing was cancelled', () => {
    expect(only(run(base({ createdById: MANAGER })), 'CANCEL_REPOST_SAME_USER')).toEqual([]);
    expect(only(run(base({ fileId: OTHER_FILE })), 'CANCEL_REPOST_SAME_USER')).toEqual([]);
    expect(only(run({ collections: [collection(1), collection(2)] }), 'CANCEL_REPOST_SAME_USER')).toEqual([]);
  });

  it('matches on who cancelled, not who posted the original', () => {
    const input = { collections: [cancelled(1, T0 + 10 * MIN, MANAGER, { createdById: AGENT }), collection(2, { createdAtMs: T0 + 12 * MIN, createdById: MANAGER })] };
    expect(only(run(input), 'CANCEL_REPOST_SAME_USER').map((h) => h.actorId)).toEqual([MANAGER]);
  });

  it('gives no amount delta across currencies', () => {
    const hits = only(run(base({ currency: 'EUR' })), 'CANCEL_REPOST_SAME_USER');
    expect(hits[0]?.amountDelta).toBeNull();
  });

  it('honours a zero-minute window as "the same millisecond"', () => {
    const input = { collections: [cancelled(1, T0 + 10 * MIN, AGENT), collection(2, { createdAtMs: T0 + 10 * MIN })] };
    expect(only(run(input, { repostWindowMinutes: 0 }), 'CANCEL_REPOST_SAME_USER')).toHaveLength(1);
  });
});

describe('(b) PERIOD_SHIFT_REPOST', () => {
  const correction = (paidAt: { year: number; month: number; day: number }) =>
    run({
      collections: [
        cancelled(1, T0 + 10 * MIN, AGENT),
        collection(2, { createdAtMs: T0 + 10 * MIN, replacesId: u(1), paidAt }),
      ],
    });

  it('is CRITICAL when the correction moves the payment into an earlier month', () => {
    expect(only(correction({ year: 2026, month: 9, day: 30 }), 'PERIOD_SHIFT_REPOST')).toEqual([
      {
        rule: 'PERIOD_SHIFT_REPOST',
        severity: 'CRITICAL',
        originalCollectionId: u(1),
        repostCollectionId: u(2),
        link: 'CORRECTION',
        fromPeriod: '2026-10',
        toPeriod: '2026-09',
        direction: 'EARLIER',
      },
    ]);
  });

  it('is a WARNING when it moves the payment into a later month', () => {
    const hits = only(correction({ year: 2026, month: 11, day: 1 }), 'PERIOD_SHIFT_REPOST');
    expect(hits.map((h) => [h.direction, h.severity])).toEqual([['LATER', 'WARNING']]);
  });

  it('crosses a year boundary correctly', () => {
    const hits = only(
      run({
        collections: [
          cancelled(1, T0, AGENT, { paidAt: { year: 2027, month: 1, day: 2 } }),
          collection(2, { replacesId: u(1), paidAt: { year: 2026, month: 12, day: 31 } }),
        ],
      }),
      'PERIOD_SHIFT_REPOST',
    );
    expect(hits.map((h) => [h.fromPeriod, h.toPeriod, h.direction])).toEqual([['2027-01', '2026-12', 'EARLIER']]);
  });

  it('ignores a date change within the same month', () => {
    expect(only(correction({ year: 2026, month: 10, day: 1 }), 'PERIOD_SHIFT_REPOST')).toEqual([]);
  });

  it('also applies to an unlinked re-post', () => {
    const hits = only(
      run({
        collections: [
          cancelled(1, T0 + 10 * MIN, AGENT),
          collection(2, { createdAtMs: T0 + 12 * MIN, paidAt: { year: 2026, month: 8, day: 31 } }),
        ],
      }),
      'PERIOD_SHIFT_REPOST',
    );
    expect(hits.map((h) => h.link)).toEqual(['UNLINKED_REPOST']);
  });
});

describe('(c) REPLACEMENT_AMOUNT_CHANGE', () => {
  it('reports the original, the new amount and the kuruş delta', () => {
    const hits = only(
      run({ collections: [cancelled(1, T0, AGENT), collection(2, { replacesId: u(1), amount: 75_050n })] }),
      'REPLACEMENT_AMOUNT_CHANGE',
    );
    expect(hits).toEqual([
      {
        rule: 'REPLACEMENT_AMOUNT_CHANGE',
        severity: 'WARNING',
        originalCollectionId: u(1),
        repostCollectionId: u(2),
        link: 'CORRECTION',
        originalAmount: '100000',
        repostAmount: '75050',
        amountDelta: '-24950',
        currencyChanged: false,
      },
    ]);
  });

  it('reports a currency change with no cross-currency delta', () => {
    const hits = only(run({ collections: [cancelled(1, T0, AGENT), collection(2, { replacesId: u(1), currency: 'EUR' })] }), 'REPLACEMENT_AMOUNT_CHANGE');
    expect(hits.map((h) => [h.currencyChanged, h.amountDelta])).toEqual([[true, null]]);
  });

  it('is exact one kuruş either side', () => {
    const delta = (amount: bigint) =>
      only(run({ collections: [cancelled(1, T0, AGENT), collection(2, { replacesId: u(1), amount })] }), 'REPLACEMENT_AMOUNT_CHANGE').map((h) => h.amountDelta);
    expect(delta(100_001n)).toEqual(['1']);
    expect(delta(99_999n)).toEqual(['-1']);
    expect(delta(100_000n)).toEqual([]);
  });

  it('reports each step of a two-step correction chain separately', () => {
    const hits = only(
      run({
        collections: [
          cancelled(1, T0, AGENT),
          cancelled(2, T0 + 60 * MIN, AGENT, { replacesId: u(1), amount: 90_000n, createdAtMs: T0 }),
          collection(3, { replacesId: u(2), amount: 80_000n, createdAtMs: T0 + 60 * MIN }),
        ],
      }),
      'REPLACEMENT_AMOUNT_CHANGE',
    );
    expect(hits.map((h) => [h.originalCollectionId, h.repostCollectionId, h.amountDelta])).toEqual([
      [u(1), u(2), '-10000'],
      [u(2), u(3), '-10000'],
    ]);
  });
});

describe('(d) ALLOCATION_DRIFT', () => {
  it('flags a live collection whose allocations fall short of its amount', () => {
    const c = collection(1, { allocations: [{ installmentId: INST, amount: 60_000n, isReversal: false }] });
    expect(only(run({ collections: [c] }), 'ALLOCATION_DRIFT')).toEqual([
      { rule: 'ALLOCATION_DRIFT', severity: 'CRITICAL', kind: 'COLLECTION_ALLOCATION_SUM', entityType: 'Collection', entityId: u(1), expected: '100000', actual: '60000' },
    ]);
  });

  it('counts an advance banked from an overpayment towards the collection (INV-2)', () => {
    const c = collection(1, { amount: 120_000n, allocations: [{ installmentId: INST, amount: 100_000n, isReversal: false }] });
    const banked = advance(60, { sourceCollectionId: u(1), amount: 20_000n });
    expect(only(run({ collections: [c], advances: [banked] }), 'ALLOCATION_DRIFT')).toEqual([]);
    expect(only(run({ collections: [c] }), 'ALLOCATION_DRIFT').map((h) => [h.expected, h.actual])).toEqual([['120000', '100000']]);
  });

  it('expects a down payment to be allocated to nothing', () => {
    const down = collection(1, { isDownPayment: true, allocations: [] });
    expect(only(run({ collections: [down] }), 'ALLOCATION_DRIFT')).toEqual([]);
    const doubleCounted = collection(1, { isDownPayment: true });
    expect(only(run({ collections: [doubleCounted] }), 'ALLOCATION_DRIFT').map((h) => [h.kind, h.expected, h.actual])).toEqual([
      ['COLLECTION_ALLOCATION_SUM', '0', '100000'],
    ]);
  });

  it('flags a cancelled collection whose reversals do not net its allocations to zero', () => {
    const c = cancelled(1, T0, AGENT, { allocations: [{ installmentId: INST, amount: 100_000n, isReversal: false }, { installmentId: INST, amount: -40_000n, isReversal: true }] });
    expect(only(run({ collections: [c] }), 'ALLOCATION_DRIFT').map((h) => [h.kind, h.expected, h.actual])).toEqual([['CANCELLED_NOT_NETTED', '0', '60000']]);
  });

  it('flags an advance banked from a cancelled collection that is still spendable', () => {
    const c = cancelled(1, T0, AGENT);
    const stillLive = advance(60, { sourceCollectionId: u(1), amount: 20_000n, usedAmount: 5_000n });
    expect(only(run({ collections: [c], advances: [stillLive] }), 'ALLOCATION_DRIFT')).toEqual([
      { rule: 'ALLOCATION_DRIFT', severity: 'CRITICAL', kind: 'ADVANCE_NOT_VOIDED', entityType: 'CustomerAdvance', entityId: u(60), expected: '0', actual: '15000' },
    ]);
    expect(only(run({ collections: [c], advances: [{ ...stillLive, voided: true, usedAmount: 0n }] }), 'ALLOCATION_DRIFT')).toEqual([]);
  });

  it('flags an installment whose paidAmount cache disagrees with its allocations', () => {
    const hits = only(run({ collections: [collection(1)], installments: [installment(150_000n)] }), 'ALLOCATION_DRIFT');
    expect(hits).toEqual([
      { rule: 'ALLOCATION_DRIFT', severity: 'CRITICAL', kind: 'INSTALLMENT_PAID_AMOUNT', entityType: 'Installment', entityId: INST, expected: '100000', actual: '150000' },
    ]);
  });

  it('counts reversal rows against the installment, so a cancellation nets out', () => {
    expect(only(run({ collections: [cancelled(1, T0, AGENT)], installments: [installment(0n)] }), 'ALLOCATION_DRIFT')).toEqual([]);
  });

  it('flags an installment with a cache but no allocations at all', () => {
    expect(only(run({ installments: [installment(1n)] }), 'ALLOCATION_DRIFT').map((h) => [h.expected, h.actual])).toEqual([['0', '1']]);
  });

  it('flags an advance used beyond its amount, not one used exactly up to it', () => {
    expect(only(run({ advances: [advance(60, { usedAmount: 20_001n })] }), 'ALLOCATION_DRIFT').map((h) => h.kind)).toEqual(['ADVANCE_OVERUSED']);
    expect(only(run({ advances: [advance(60, { usedAmount: 20_000n })] }), 'ALLOCATION_DRIFT')).toEqual([]);
  });
});

describe('(e) LEDGER_REVERSAL_ANOMALY', () => {
  it('flags a cancelled collection whose credit was never reversed', () => {
    const hits = only(run({ collections: [cancelled(1, T0, AGENT)], ledger: [credit(10, u(1))] }), 'LEDGER_REVERSAL_ANOMALY');
    expect(hits).toEqual([
      { rule: 'LEDGER_REVERSAL_ANOMALY', severity: 'CRITICAL', kind: 'UNREVERSED_CANCELLATION', entryIds: [u(10)], collectionId: u(1) },
    ]);
  });

  it('flags a live collection whose credit was reversed', () => {
    const c1 = credit(10, u(1));
    const hits = only(run({ collections: [collection(1)], ledger: [c1, reversal(11, c1)] }), 'LEDGER_REVERSAL_ANOMALY');
    expect(hits.map((h) => [h.kind, h.collectionId])).toEqual([['REVERSED_LIVE_COLLECTION', u(1)]]);
  });

  it('surfaces the chain-replay anomalies', () => {
    const c1 = credit(10, u(1));
    const short = { ...reversal(11, c1), debit: 90_000n };
    const hits = only(run({ collections: [cancelled(1, T0, AGENT)], ledger: [c1, short] }), 'LEDGER_REVERSAL_ANOMALY');
    expect(hits).toEqual([{ rule: 'LEDGER_REVERSAL_ANOMALY', severity: 'CRITICAL', kind: 'REVERSAL_NOT_MIRRORED', entryIds: [u(10), u(11)], collectionId: null }]);
  });
});

describe('runForensicRules — output', () => {
  it('orders hits by rule, then by the ids they name', () => {
    const input: ForensicRuleInput = {
      collections: [
        cancelled(1, T0 + 10 * MIN, AGENT),
        collection(2, { createdAtMs: T0 + 12 * MIN, amount: 50_000n, paidAt: { year: 2026, month: 9, day: 1 } }),
      ],
      installments: [installment(999n)],
      advances: [],
      ledger: [credit(10, u(1))],
    };
    const rules = run(input).map((h) => h.rule);
    expect(rules).toEqual([
      'CANCEL_REPOST_SAME_USER',
      'PERIOD_SHIFT_REPOST',
      'REPLACEMENT_AMOUNT_CHANGE',
      'ALLOCATION_DRIFT',
      'LEDGER_REVERSAL_ANOMALY',
    ]);
  });

  it('is deterministic whatever order the rows arrive in (property)', () => {
    const input = cleanCorrection();
    const tampered: ForensicRuleInput = {
      ...input,
      collections: [...input.collections, cancelled(3, T0 + 20 * MIN, AGENT), collection(4, { createdAtMs: T0 + 21 * MIN, amount: 1n })],
      installments: [installment(7n)],
    };
    const expected = run(tampered);
    fc.assert(
      fc.property(fc.shuffledSubarray([...tampered.collections], { minLength: tampered.collections.length }), fc.shuffledSubarray([...tampered.ledger], { minLength: tampered.ledger.length }), (collections, ledger) => {
        expect(run({ ...tampered, collections, ledger })).toEqual(expected);
      }),
    );
  });

  it('never flags a well-formed history of postings, cancellations and corrections (property)', () => {
    // Generates what the services can actually write: each step either
    // posts a fresh collection or corrects the latest live one (cancel +
    // linked re-post, same instant, same user). Books balanced throughout,
    // re-posts outside any unlinked window — so no rule may fire except the
    // amount and period rules, which look at corrections by design.
    fc.assert(
      fc.property(
        fc.array(fc.record({ correct: fc.boolean(), amount: fc.bigInt({ min: 1n, max: 10n ** 12n }) }), { minLength: 1, maxLength: 10 }),
        (steps) => {
          const collections: ForensicCollectionInput[] = [];
          const ledger: ForensicLedgerInput[] = [];
          let n = 1;
          let paid = 0n;
          for (const [i, step] of steps.entries()) {
            const at = T0 + i * 24 * 60 * MIN; // a day apart: never inside the unlinked window
            const live = collections.filter((c) => c.cancelledAtMs === null).at(-1);
            let replacesId: string | null = null;
            if (step.correct && live) {
              const idx = collections.indexOf(live);
              collections[idx] = { ...live, cancelledAtMs: at, cancelledById: AGENT, allocations: [...live.allocations, { installmentId: INST, amount: -live.amount, isReversal: true }] };
              const liveCredit = ledger.find((e) => e.sourceId === live.id && e.entryType === 'COLLECTION');
              if (liveCredit) ledger.push(reversal(1000 + n, liveCredit));
              paid -= live.amount;
              replacesId = live.id;
            }
            const id = n++;
            collections.push(collection(id, { amount: step.amount, createdAtMs: at, replacesId, allocations: [{ installmentId: INST, amount: step.amount, isReversal: false }] }));
            ledger.push(credit(2000 + id, u(id), step.amount));
            paid += step.amount;
          }
          const hits = run({ collections, ledger, installments: [installment(paid, { amount: 10n ** 15n })], advances: [] });
          const unexpected = hits.filter((h) => h.rule !== 'REPLACEMENT_AMOUNT_CHANGE');
          expect(unexpected).toEqual([]);
        },
      ),
    );
  });
});
