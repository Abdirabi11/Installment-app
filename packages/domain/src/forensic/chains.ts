import type {
  CollectionChain,
  CollectionChainAnomaly,
  LedgerChainAnomaly,
  LedgerEntryTypeValue,
  LedgerSourceGroup,
} from '@alacak-takip/shared';

import type { LocalDate } from '../schedule/localDate.js';

// ══════════ Adli Muhasebe — chain replay (§12.4) ══════════
// Rebuilds, from the rows themselves, the two histories a forensic review
// walks: which collection replaced which (Collection.replacesId, §17), and
// which ledger entry reversed which (LedgerEntry.reversesId, §5). Pure: the
// caller loads the rows; timestamps come in as epoch milliseconds.
//
// Money: bigint minor units (kuruş), each amount with its currency.

export type ForensicAllocationInput = {
  readonly installmentId: string;
  readonly amount: bigint; // signed: a reversal row is the negated original
  readonly isReversal: boolean;
};

export type ForensicCollectionInput = {
  readonly id: string;
  readonly fileId: string;
  readonly amount: bigint;
  readonly currency: string;
  readonly paidAt: LocalDate;
  readonly isDownPayment: boolean;
  readonly createdAtMs: number;
  readonly createdById: string;
  readonly cancelledAtMs: number | null;
  readonly cancelledById: string | null;
  readonly replacesId: string | null;
  readonly fundedByAdvanceId: string | null;
  readonly allocations: readonly ForensicAllocationInput[];
};

export type ForensicLedgerInput = {
  readonly id: string;
  readonly entryType: LedgerEntryTypeValue;
  readonly debit: bigint;
  readonly credit: bigint;
  readonly currency: string;
  readonly sourceType: string;
  readonly sourceId: string;
  readonly reversesId: string | null;
};

// Oldest first, id as the tie-break, so every output below is independent
// of the order the rows were loaded in.
export const byCreation = (a: ForensicCollectionInput, b: ForensicCollectionInput): number =>
  a.createdAtMs - b.createdAtMs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

const sortedIds = (ids: readonly string[]): string[] => [...ids].sort();

export type CollectionChainReplay = {
  readonly chains: readonly CollectionChain[];
  readonly anomalies: readonly CollectionChainAnomaly[];
};

// Each chain starts at an original — a collection that replaces nothing, or
// whose predecessor is missing from the rows (MISSING_PREDECESSOR) — and
// follows its replacement forward. A correction is cancel + one re-post, so
// a collection replaced twice (FORKED_REPLACEMENT) should be impossible; the
// chain follows the oldest replacement and each later one starts a chain of
// its own, so no row is dropped. Rows no original leads to can only be a
// replacement loop (REPLACEMENT_CYCLE): reported, never walked.
export const buildCollectionChains = (collections: readonly ForensicCollectionInput[]): CollectionChainReplay => {
  const ordered = [...collections].sort(byCreation);
  const byId = new Map(ordered.map((c) => [c.id, c]));
  const replacedBy = new Map<string, ForensicCollectionInput[]>();
  const anomalies: CollectionChainAnomaly[] = [];
  const starts: ForensicCollectionInput[] = [];

  for (const c of ordered) {
    if (c.replacesId === null) {
      starts.push(c);
    } else if (!byId.has(c.replacesId)) {
      anomalies.push({ kind: 'MISSING_PREDECESSOR', collectionIds: [c.id] });
      starts.push(c);
    } else {
      const siblings = replacedBy.get(c.replacesId) ?? [];
      siblings.push(c);
      replacedBy.set(c.replacesId, siblings);
    }
  }

  const visited = new Set<string>();
  const chains: CollectionChain[] = [];
  for (let i = 0; i < starts.length; i += 1) {
    const root = starts[i];
    if (root === undefined || visited.has(root.id)) continue;
    const members: ForensicCollectionInput[] = [];
    let current: ForensicCollectionInput | undefined = root;
    while (current !== undefined && !visited.has(current.id)) {
      visited.add(current.id);
      members.push(current);
      const next: ForensicCollectionInput[] = replacedBy.get(current.id) ?? [];
      if (next.length > 1) {
        anomalies.push({ kind: 'FORKED_REPLACEMENT', collectionIds: [current.id, ...next.map((n) => n.id)] });
        starts.push(...next.slice(1));
      }
      current = next[0];
    }
    chains.push({
      rootId: root.id,
      memberIds: members.map((m) => m.id),
      liveIds: members.filter((m) => m.cancelledAtMs === null).map((m) => m.id),
    });
  }

  const unreached = ordered.filter((c) => !visited.has(c.id)).map((c) => c.id);
  if (unreached.length > 0) {
    anomalies.push({ kind: 'REPLACEMENT_CYCLE', collectionIds: sortedIds(unreached) });
  }

  return { chains, anomalies };
};

export type LedgerChainReplay = {
  readonly groups: readonly LedgerSourceGroup[];
  readonly reversals: readonly { reversalId: string; reversesId: string }[];
  readonly anomalies: readonly LedgerChainAnomaly[];
  // Every entry some entry in the set reverses — what the rules ask
  // "was this credit reversed?" against.
  readonly reversedIds: ReadonlySet<string>;
};

// Groups entries by what produced them (sourceType/sourceId), links each
// reversal to the entry it reverses, and checks the §5 rule that "each
// REVERSAL mirrors exactly the entry it reverses": its debit is the
// original's credit and its credit the original's debit, same currency.
export const buildLedgerChains = (entries: readonly ForensicLedgerInput[]): LedgerChainReplay => {
  const byId = new Map(entries.map((e) => [e.id, e]));
  const anomalies: LedgerChainAnomaly[] = [];
  const reversals: { reversalId: string; reversesId: string }[] = [];
  const reversersOf = new Map<string, string[]>();

  for (const e of entries) {
    if (e.reversesId === null) {
      if (e.entryType === 'REVERSAL') anomalies.push({ kind: 'REVERSAL_WITHOUT_TARGET', entryIds: [e.id] });
      continue;
    }
    if (e.entryType !== 'REVERSAL') {
      anomalies.push({ kind: 'REVERSAL_WITHOUT_TARGET', entryIds: [e.id] });
    }
    reversals.push({ reversalId: e.id, reversesId: e.reversesId });
    const target = byId.get(e.reversesId);
    if (target === undefined) {
      anomalies.push({ kind: 'DANGLING_REVERSAL', entryIds: [e.id] });
    } else if (e.debit !== target.credit || e.credit !== target.debit || e.currency !== target.currency) {
      anomalies.push({ kind: 'REVERSAL_NOT_MIRRORED', entryIds: [target.id, e.id] });
    }
    const list = reversersOf.get(e.reversesId) ?? [];
    list.push(e.id);
    reversersOf.set(e.reversesId, list);
  }
  for (const [targetId, reverserIds] of reversersOf) {
    if (reverserIds.length > 1) {
      anomalies.push({ kind: 'DOUBLE_REVERSAL', entryIds: [targetId, ...sortedIds(reverserIds)] });
    }
  }

  const groupKey = (e: ForensicLedgerInput): string => `${e.sourceType}:${e.sourceId}`;
  const grouped = new Map<string, ForensicLedgerInput[]>();
  for (const e of entries) {
    const list = grouped.get(groupKey(e)) ?? [];
    list.push(e);
    grouped.set(groupKey(e), list);
  }
  const groups: LedgerSourceGroup[] = [];
  for (const list of grouped.values()) {
    const first = list[0];
    if (first === undefined) continue;
    const perCurrency = new Map<string, { debit: bigint; credit: bigint }>();
    for (const e of list) {
      const t = perCurrency.get(e.currency) ?? { debit: 0n, credit: 0n };
      perCurrency.set(e.currency, { debit: t.debit + e.debit, credit: t.credit + e.credit });
    }
    groups.push({
      sourceType: first.sourceType,
      sourceId: first.sourceId,
      entryIds: list.map((e) => e.id),
      net: [...perCurrency.entries()]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([currency, t]) => ({ currency, debit: t.debit.toString(), credit: t.credit.toString() })),
    });
  }
  groups.sort((a, b) => (a.sourceType + a.sourceId < b.sourceType + b.sourceId ? -1 : 1));

  return { groups, reversals, anomalies, reversedIds: new Set(reversersOf.keys()) };
};
