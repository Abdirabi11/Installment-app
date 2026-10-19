import { FORENSIC_RULES, type ForensicRuleHit } from '@alacak-takip/shared';

import type { LocalDate } from '../schedule/localDate.js';
import { buildLedgerChains, byCreation, type ForensicCollectionInput, type ForensicLedgerInput } from './chains.js';

// ══════════ Adli Muhasebe — deterministic suspicious-sequence rules (§12.4) ══════════
// Run on every finding before (and whether or not) a model ever looks at
// it. Pure: same rows in, same hits out, in a stable order. Bump
// FORENSIC_RULES_VERSION whenever a rule's meaning changes, so a stored
// report can be read against the rules that produced it.
export const FORENSIC_RULES_VERSION = 'forensic-rules/v1';

export type ForensicInstallmentInput = {
  readonly id: string;
  readonly amount: bigint;
  readonly paidAmount: bigint; // the cache (§5)
  readonly currency: string; // the file's
};

export type ForensicAdvanceInput = {
  readonly id: string;
  readonly amount: bigint;
  readonly usedAmount: bigint;
  readonly currency: string;
  readonly sourceCollectionId: string | null;
  readonly voided: boolean;
};

export type ForensicRuleInput = {
  readonly collections: readonly ForensicCollectionInput[];
  readonly installments: readonly ForensicInstallmentInput[];
  readonly advances: readonly ForensicAdvanceInput[];
  readonly ledger: readonly ForensicLedgerInput[];
};

export type ForensicRuleConfig = {
  // CANCEL_REPOST_SAME_USER: how close, either side of the cancellation, a
  // re-post by the same user must be to count as one.
  readonly repostWindowMinutes: number;
};

const MINUTE_MS = 60_000;

const period = (d: LocalDate): string => `${d.year}-${String(d.month).padStart(2, '0')}`;

const sum = (values: readonly bigint[]): bigint => values.reduce((a, b) => a + b, 0n);

type RepostPair = {
  readonly original: ForensicCollectionInput;
  readonly repost: ForensicCollectionInput;
  readonly link: 'CORRECTION' | 'UNLINKED_REPOST';
};

const amountDelta = (from: ForensicCollectionInput, to: ForensicCollectionInput): string | null =>
  from.currency === to.currency ? (to.amount - from.amount).toString() : null;

// (a) A collection cancelled by U, and another collection on the same file
// posted by U within the window. A §17 correction does exactly this — but in
// one transaction and linked by replacesId — so the formal correction of the
// cancelled collection is never a hit here (rules b and c look at it
// instead). What is left is the pattern that bypasses that linkage.
const cancelRepostPairs = (collections: readonly ForensicCollectionInput[], windowMs: number): RepostPair[] => {
  const pairs: RepostPair[] = [];
  for (const cancelled of collections) {
    if (cancelled.cancelledAtMs === null || cancelled.cancelledById === null) continue;
    for (const repost of collections) {
      if (repost.id === cancelled.id || repost.fileId !== cancelled.fileId) continue;
      if (repost.replacesId === cancelled.id) continue;
      if (repost.createdById !== cancelled.cancelledById) continue;
      if (Math.abs(repost.createdAtMs - cancelled.cancelledAtMs) > windowMs) continue;
      pairs.push({ original: cancelled, repost, link: 'UNLINKED_REPOST' });
    }
  }
  return pairs;
};

const correctionPairs = (collections: readonly ForensicCollectionInput[]): RepostPair[] => {
  const byId = new Map(collections.map((c) => [c.id, c]));
  const pairs: RepostPair[] = [];
  for (const repost of collections) {
    const original = repost.replacesId === null ? undefined : byId.get(repost.replacesId);
    if (original !== undefined) pairs.push({ original, repost, link: 'CORRECTION' });
  }
  return pairs;
};

// (b) The re-post moved the payment to another calendar month. Moving it
// earlier rewrites a period that may already be reported on, so that is
// CRITICAL; moving it later is a WARNING.
const periodShiftHits = (pairs: readonly RepostPair[]): ForensicRuleHit[] =>
  pairs.flatMap(({ original, repost, link }): ForensicRuleHit[] => {
    const from = period(original.paidAt);
    const to = period(repost.paidAt);
    if (from === to) return [];
    const direction = to < from ? 'EARLIER' : 'LATER';
    return [
      {
        rule: 'PERIOD_SHIFT_REPOST',
        severity: direction === 'EARLIER' ? 'CRITICAL' : 'WARNING',
        originalCollectionId: original.id,
        repostCollectionId: repost.id,
        link,
        fromPeriod: from,
        toPeriod: to,
        direction,
      },
    ];
  });

// (c) The re-post's amount (or currency) is not the original's.
const amountChangeHits = (pairs: readonly RepostPair[]): ForensicRuleHit[] =>
  pairs.flatMap(({ original, repost, link }): ForensicRuleHit[] => {
    const currencyChanged = original.currency !== repost.currency;
    if (!currencyChanged && original.amount === repost.amount) return [];
    return [
      {
        rule: 'REPLACEMENT_AMOUNT_CHANGE',
        severity: 'WARNING',
        originalCollectionId: original.id,
        repostCollectionId: repost.id,
        link,
        originalAmount: original.amount.toString(),
        repostAmount: repost.amount.toString(),
        amountDelta: amountDelta(original, repost),
        currencyChanged,
      },
    ];
  });

// (d) Allocation and advance sums against their parents — the §12.3 INV-2
// and cache checks, restated over just this customer's rows so the report
// says which rows disagree. expected is what the source rows say; actual is
// what the parent records.
const allocationDriftHits = (input: ForensicRuleInput): ForensicRuleHit[] => {
  const hits: ForensicRuleHit[] = [];
  const bankedFrom = new Map<string, ForensicAdvanceInput[]>();
  for (const a of input.advances) {
    if (a.sourceCollectionId === null) continue;
    const list = bankedFrom.get(a.sourceCollectionId) ?? [];
    list.push(a);
    bankedFrom.set(a.sourceCollectionId, list);
  }

  for (const c of input.collections) {
    const banked = bankedFrom.get(c.id) ?? [];
    if (c.cancelledAtMs === null) {
      // A down payment is allocated to nothing by design (INV-1): its
      // installments cover only total − down payment.
      const expected = c.isDownPayment ? 0n : c.amount;
      const actual = sum(c.allocations.filter((a) => !a.isReversal).map((a) => a.amount)) + sum(banked.map((a) => a.amount));
      if (expected !== actual) {
        hits.push({
          rule: 'ALLOCATION_DRIFT',
          severity: 'CRITICAL',
          kind: 'COLLECTION_ALLOCATION_SUM',
          entityType: 'Collection',
          entityId: c.id,
          expected: expected.toString(),
          actual: actual.toString(),
        });
      }
      continue;
    }
    const net = sum(c.allocations.map((a) => a.amount));
    if (net !== 0n) {
      hits.push({
        rule: 'ALLOCATION_DRIFT',
        severity: 'CRITICAL',
        kind: 'CANCELLED_NOT_NETTED',
        entityType: 'Collection',
        entityId: c.id,
        expected: '0',
        actual: net.toString(),
      });
    }
    for (const a of banked) {
      if (a.voided) continue;
      hits.push({
        rule: 'ALLOCATION_DRIFT',
        severity: 'CRITICAL',
        kind: 'ADVANCE_NOT_VOIDED',
        entityType: 'CustomerAdvance',
        entityId: a.id,
        expected: '0', // spendable balance of an advance whose source was cancelled
        actual: (a.amount - a.usedAmount).toString(),
      });
    }
  }

  const allocatedTo = new Map<string, bigint>();
  for (const c of input.collections) {
    for (const a of c.allocations) allocatedTo.set(a.installmentId, (allocatedTo.get(a.installmentId) ?? 0n) + a.amount);
  }
  for (const i of input.installments) {
    const allocated = allocatedTo.get(i.id) ?? 0n;
    if (allocated !== i.paidAmount) {
      hits.push({
        rule: 'ALLOCATION_DRIFT',
        severity: 'CRITICAL',
        kind: 'INSTALLMENT_PAID_AMOUNT',
        entityType: 'Installment',
        entityId: i.id,
        expected: allocated.toString(),
        actual: i.paidAmount.toString(),
      });
    }
  }

  for (const a of input.advances) {
    if (a.usedAmount > a.amount) {
      hits.push({
        rule: 'ALLOCATION_DRIFT',
        severity: 'CRITICAL',
        kind: 'ADVANCE_OVERUSED',
        entityType: 'CustomerAdvance',
        entityId: a.id,
        expected: a.amount.toString(),
        actual: a.usedAmount.toString(),
      });
    }
  }
  return hits;
};

// (e) The ledger's own reversal chains (buildLedgerChains), plus whether
// each collection's COLLECTION credit is reversed exactly when the
// collection is cancelled (cancelCollectionCore writes that reversal in the
// cancelling transaction).
const ledgerHits = (input: ForensicRuleInput): ForensicRuleHit[] => {
  const replay = buildLedgerChains(input.ledger);
  const hits: ForensicRuleHit[] = replay.anomalies.map((a) => ({
    rule: 'LEDGER_REVERSAL_ANOMALY',
    severity: 'CRITICAL',
    kind: a.kind,
    entryIds: [...a.entryIds],
    collectionId: null,
  }));

  const creditsOf = new Map<string, ForensicLedgerInput[]>();
  for (const e of input.ledger) {
    if (e.sourceType !== 'Collection' || e.entryType !== 'COLLECTION') continue;
    const list = creditsOf.get(e.sourceId) ?? [];
    list.push(e);
    creditsOf.set(e.sourceId, list);
  }
  for (const c of input.collections) {
    for (const credit of creditsOf.get(c.id) ?? []) {
      const reversed = replay.reversedIds.has(credit.id);
      if (c.cancelledAtMs !== null && !reversed) {
        hits.push({ rule: 'LEDGER_REVERSAL_ANOMALY', severity: 'CRITICAL', kind: 'UNREVERSED_CANCELLATION', entryIds: [credit.id], collectionId: c.id });
      } else if (c.cancelledAtMs === null && reversed) {
        hits.push({ rule: 'LEDGER_REVERSAL_ANOMALY', severity: 'CRITICAL', kind: 'REVERSED_LIVE_COLLECTION', entryIds: [credit.id], collectionId: c.id });
      }
    }
  }
  return hits;
};

// The id fields that identify a hit, for a stable order within a rule.
const hitKey = (h: ForensicRuleHit): string => {
  switch (h.rule) {
    case 'CANCEL_REPOST_SAME_USER':
      return `${h.cancelledCollectionId}|${h.repostCollectionId}`;
    case 'PERIOD_SHIFT_REPOST':
    case 'REPLACEMENT_AMOUNT_CHANGE':
      return `${h.originalCollectionId}|${h.repostCollectionId}|${h.link}`;
    case 'ALLOCATION_DRIFT':
      return `${h.kind}|${h.entityId}`;
    case 'LEDGER_REVERSAL_ANOMALY':
      return `${h.kind}|${h.entryIds.join(',')}|${h.collectionId ?? ''}`;
  }
};

export const runForensicRules = (input: ForensicRuleInput, config: ForensicRuleConfig): ForensicRuleHit[] => {
  if (!Number.isSafeInteger(config.repostWindowMinutes) || config.repostWindowMinutes < 0) {
    throw new RangeError('repostWindowMinutes must be a non-negative integer');
  }
  const collections = [...input.collections].sort(byCreation);
  const unlinked = cancelRepostPairs(collections, config.repostWindowMinutes * MINUTE_MS);
  const reposts = [...correctionPairs(collections), ...unlinked];

  const hits: ForensicRuleHit[] = [
    ...unlinked.map(
      ({ original, repost }): ForensicRuleHit => ({
        rule: 'CANCEL_REPOST_SAME_USER',
        severity: 'WARNING',
        cancelledCollectionId: original.id,
        repostCollectionId: repost.id,
        // Both non-null: cancelRepostPairs only pairs cancelled collections.
        actorId: original.cancelledById ?? repost.createdById,
        minutesApart: Math.floor(Math.abs(repost.createdAtMs - (original.cancelledAtMs ?? repost.createdAtMs)) / MINUTE_MS),
        amountDelta: amountDelta(original, repost),
      }),
    ),
    ...periodShiftHits(reposts),
    ...amountChangeHits(reposts),
    ...allocationDriftHits({ ...input, collections }),
    ...ledgerHits({ ...input, collections }),
  ];

  const ruleOrder = (h: ForensicRuleHit): number => FORENSIC_RULES.indexOf(h.rule);
  return hits.sort((a, b) => ruleOrder(a) - ruleOrder(b) || (hitKey(a) < hitKey(b) ? -1 : hitKey(a) > hitKey(b) ? 1 : 0));
};
