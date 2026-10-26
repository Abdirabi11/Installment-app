import { collectionChainAnomalySchema, ledgerChainAnomalySchema, ledgerSourceGroupSchema } from '@alacak-takip/shared';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  buildCollectionChains,
  buildLedgerChains,
  type ForensicCollectionInput,
  type ForensicLedgerInput,
} from '../src/forensic/chains.js';

// Ids must be real UUIDs: the chain views are parsed through the shared
// allowlist schemas before they reach the model.
const u = (n: number): string => `00000000-0000-4000-8000-${n.toString().padStart(12, '0')}`;
const T0 = Date.UTC(2026, 9, 1, 9, 0, 0);
const MIN = 60_000;

const collection = (n: number, over: Partial<ForensicCollectionInput> = {}): ForensicCollectionInput => ({
  id: u(n),
  fileId: u(900),
  amount: 100_000n,
  currency: 'TRY',
  paidAt: { year: 2026, month: 10, day: 1 },
  isDownPayment: false,
  createdAtMs: T0 + n * MIN,
  createdById: u(800),
  cancelledAtMs: null,
  cancelledById: null,
  replacesId: null,
  fundedByAdvanceId: null,
  allocations: [],
  ...over,
});

const entry = (n: number, over: Partial<ForensicLedgerInput> = {}): ForensicLedgerInput => ({
  id: u(n),
  entryType: 'COLLECTION',
  debit: 0n,
  credit: 100_000n,
  currency: 'TRY',
  sourceType: 'Collection',
  sourceId: u(1),
  reversesId: null,
  ...over,
});

describe('buildCollectionChains', () => {
  it('makes one chain per collection that was never corrected', () => {
    const { chains, anomalies } = buildCollectionChains([collection(2), collection(1)]);
    expect(anomalies).toEqual([]);
    expect(chains).toEqual([
      { rootId: u(1), memberIds: [u(1)], liveIds: [u(1)] },
      { rootId: u(2), memberIds: [u(2)], liveIds: [u(2)] },
    ]);
  });

  it('follows a correction chain from the original to the live replacement', () => {
    const rows = [
      collection(3, { replacesId: u(2) }),
      collection(1, { cancelledAtMs: T0 + 2 * MIN, cancelledById: u(800) }),
      collection(2, { replacesId: u(1), cancelledAtMs: T0 + 3 * MIN, cancelledById: u(800) }),
    ];
    const { chains, anomalies } = buildCollectionChains(rows);
    expect(anomalies).toEqual([]);
    expect(chains).toEqual([{ rootId: u(1), memberIds: [u(1), u(2), u(3)], liveIds: [u(3)] }]);
  });

  it('is independent of the order the rows were loaded in', () => {
    const rows = [
      collection(1, { cancelledAtMs: T0 + 2 * MIN, cancelledById: u(800) }),
      collection(2, { replacesId: u(1) }),
      collection(5),
    ];
    const expected = buildCollectionChains(rows);
    expect(buildCollectionChains([...rows].reverse())).toEqual(expected);
    expect(buildCollectionChains([rows[2]!, rows[0]!, rows[1]!])).toEqual(expected);
  });

  it('starts a chain at a replacement whose predecessor is missing, and says so', () => {
    const { chains, anomalies } = buildCollectionChains([collection(2, { replacesId: u(77) })]);
    expect(anomalies).toEqual([{ kind: 'MISSING_PREDECESSOR', collectionIds: [u(2)] }]);
    expect(chains).toEqual([{ rootId: u(2), memberIds: [u(2)], liveIds: [u(2)] }]);
  });

  it('reports a collection replaced twice and keeps both replacements', () => {
    const rows = [
      collection(1, { cancelledAtMs: T0 + 2 * MIN, cancelledById: u(800) }),
      collection(2, { replacesId: u(1) }),
      collection(3, { replacesId: u(1) }),
    ];
    const { chains, anomalies } = buildCollectionChains(rows);
    expect(anomalies).toEqual([{ kind: 'FORKED_REPLACEMENT', collectionIds: [u(1), u(2), u(3)] }]);
    expect(chains).toEqual([
      { rootId: u(1), memberIds: [u(1), u(2)], liveIds: [u(2)] },
      { rootId: u(3), memberIds: [u(3)], liveIds: [u(3)] },
    ]);
  });

  it('reports a replacement loop instead of walking it forever', () => {
    const rows = [collection(1, { replacesId: u(2) }), collection(2, { replacesId: u(1) }), collection(3)];
    const { chains, anomalies } = buildCollectionChains(rows);
    expect(chains).toEqual([{ rootId: u(3), memberIds: [u(3)], liveIds: [u(3)] }]);
    expect(anomalies).toEqual([{ kind: 'REPLACEMENT_CYCLE', collectionIds: [u(1), u(2)] }]);
  });

  it('reports a self-replacing collection as a loop', () => {
    const { chains, anomalies } = buildCollectionChains([collection(1, { replacesId: u(1) })]);
    expect(chains).toEqual([]);
    expect(anomalies).toEqual([{ kind: 'REPLACEMENT_CYCLE', collectionIds: [u(1)] }]);
  });

  it('places every row in exactly one chain or one loop report (property)', () => {
    fc.assert(
      fc.property(fc.array(fc.option(fc.integer({ min: 1, max: 12 }), { nil: null }), { minLength: 1, maxLength: 12 }), (links) => {
        const rows = links.map((target, i) => collection(i + 1, { replacesId: target === null ? null : u(target) }));
        const { chains, anomalies } = buildCollectionChains(rows);
        const inChains = chains.flatMap((c) => c.memberIds);
        const inLoops = anomalies.filter((a) => a.kind === 'REPLACEMENT_CYCLE').flatMap((a) => a.collectionIds);
        const placed = [...inChains, ...inLoops].sort();
        expect(placed).toEqual(rows.map((r) => r.id).sort());
        for (const a of anomalies) collectionChainAnomalySchema.parse(a);
      }),
    );
  });
});

describe('buildLedgerChains', () => {
  it('links a mirrored reversal to its original without anomalies', () => {
    const replay = buildLedgerChains([entry(10), entry(11, { entryType: 'REVERSAL', debit: 100_000n, credit: 0n, reversesId: u(10) })]);
    expect(replay.anomalies).toEqual([]);
    expect(replay.reversals).toEqual([{ reversalId: u(11), reversesId: u(10) }]);
    expect([...replay.reversedIds]).toEqual([u(10)]);
    expect(replay.groups).toEqual([
      { sourceType: 'Collection', sourceId: u(1), entryIds: [u(10), u(11)], net: [{ currency: 'TRY', debit: '100000', credit: '100000' }] },
    ]);
  });

  it('flags a reversal of an entry that does not exist', () => {
    const replay = buildLedgerChains([entry(11, { entryType: 'REVERSAL', debit: 100_000n, credit: 0n, reversesId: u(99) })]);
    expect(replay.anomalies).toEqual([{ kind: 'DANGLING_REVERSAL', entryIds: [u(11)] }]);
  });

  it('flags an entry reversed twice', () => {
    const rev = (n: number) => entry(n, { entryType: 'REVERSAL', debit: 100_000n, credit: 0n, reversesId: u(10) });
    const replay = buildLedgerChains([entry(10), rev(12), rev(11)]);
    expect(replay.anomalies).toEqual([{ kind: 'DOUBLE_REVERSAL', entryIds: [u(10), u(11), u(12)] }]);
  });

  it('flags a reversal that does not mirror its original — amount, side or currency', () => {
    const cases: Array<Partial<ForensicLedgerInput>> = [
      { debit: 99_999n, credit: 0n }, // wrong amount
      { debit: 0n, credit: 100_000n }, // same side instead of the opposite one
      { debit: 100_000n, credit: 0n, currency: 'EUR' }, // other currency
    ];
    for (const over of cases) {
      const replay = buildLedgerChains([entry(10), entry(11, { entryType: 'REVERSAL', reversesId: u(10), ...over })]);
      expect(replay.anomalies, JSON.stringify(over, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v))).toEqual([
        { kind: 'REVERSAL_NOT_MIRRORED', entryIds: [u(10), u(11)] },
      ]);
    }
  });

  it('flags a REVERSAL with no target and a reversesId on a non-reversal entry', () => {
    const replay = buildLedgerChains([
      entry(10),
      entry(11, { entryType: 'REVERSAL', debit: 100_000n, credit: 0n }),
      entry(12, { entryType: 'COLLECTION', debit: 100_000n, credit: 0n, reversesId: u(10) }),
    ]);
    expect(replay.anomalies).toEqual([
      { kind: 'REVERSAL_WITHOUT_TARGET', entryIds: [u(11)] },
      { kind: 'REVERSAL_WITHOUT_TARGET', entryIds: [u(12)] },
    ]);
  });

  it('nets each source per currency, never across currencies', () => {
    const replay = buildLedgerChains([
      entry(10, { credit: 500n }),
      entry(11, { credit: 700n, currency: 'EUR' }),
      entry(12, { credit: 300n }),
      entry(13, { sourceType: 'Refund', sourceId: u(2), credit: 0n, debit: 50n }),
    ]);
    expect(replay.groups).toEqual([
      {
        sourceType: 'Collection',
        sourceId: u(1),
        entryIds: [u(10), u(11), u(12)],
        net: [
          { currency: 'EUR', debit: '0', credit: '700' },
          { currency: 'TRY', debit: '0', credit: '800' },
        ],
      },
      { sourceType: 'Refund', sourceId: u(2), entryIds: [u(13)], net: [{ currency: 'TRY', debit: '50', credit: '0' }] },
    ]);
    for (const g of replay.groups) ledgerSourceGroupSchema.parse(g);
  });

  it('keeps exact kuruş totals far beyond Number.MAX_SAFE_INTEGER', () => {
    const big = 10n ** 17n + 1n; // 18 digits — the DECIMAL(18,2) ceiling
    const replay = buildLedgerChains([entry(10, { credit: big }), entry(11, { entryType: 'REVERSAL', debit: big, credit: 0n, reversesId: u(10) })]);
    expect(replay.anomalies).toEqual([]);
    expect(replay.groups[0]?.net).toEqual([{ currency: 'TRY', debit: big.toString(), credit: big.toString() }]);
  });

  it('produces only schema-valid anomalies (property)', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            reverses: fc.option(fc.integer({ min: 1, max: 8 }), { nil: null }),
            isReversal: fc.boolean(),
            debit: fc.bigInt({ min: 0n, max: 10n ** 6n }),
            credit: fc.bigInt({ min: 0n, max: 10n ** 6n }),
          }),
          { maxLength: 8 },
        ),
        (rows) => {
          const replay = buildLedgerChains(
            rows.map((r, i) =>
              entry(i + 1, {
                entryType: r.isReversal ? 'REVERSAL' : 'COLLECTION',
                debit: r.debit,
                credit: r.credit,
                reversesId: r.reverses === null ? null : u(r.reverses),
              }),
            ),
          );
          for (const a of replay.anomalies) ledgerChainAnomalySchema.parse(a);
        },
      ),
    );
  });
});
