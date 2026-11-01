import { daysBetween } from '../collection/controls.js';
import { err, ok, type Result } from '../result.js';
import { addDays, addMonthsWithAnchor, compareLocalDate, type LocalDate } from '../schedule/localDate.js';
import { carryForward, type CarryForwardInstallment } from '../state/carryForward.js';

// ══════════ Plan versions: vade değiştirme, borç azaltma, borç silme ══════════
// Spec §24: "Mevcut taksit planı doğrudan değiştirilmemelidir … Yeni Plan
// Versiyonu olarak oluşturulmalıdır. Eski plan geçmişte korunmalıdır."
// (§41.3, §41.8). None of these operations edits an installment: the plan in
// force is SUPERSEDED, keeping every row and allocation as it was (INV-6),
// and a new version holds only what is still owed — one line per open
// installment, for its remaining amount, on its EFFECTIVE due date (a
// Devreden Bakiye remainder keeps the date it was carried to, §8.1), keeping
// its seq. Paid history stays on the old version.
//
// Generalised INV-1 — what reconciliation checks for every file:
//   downPayment + Σ paid on superseded versions + Σ active installments
//     + Σ reductions + Σ write-offs = totalAmount
// Every function here keeps it by construction and says so in its result:
// a vade change moves no money, a reduction of X makes the new version
// exactly X smaller, a write-off leaves nothing, a reinstatement (collection
// reversal) adds back exactly what the cancelled collection had paid.
//
// Pure: no clock, no I/O. "today" is the İstanbul business date, passed in.

export type PlanLine = {
  readonly sourceInstallmentId: string;
  readonly seq: number;
  readonly dueDate: LocalDate;
  readonly amount: bigint;
};

export type PlanChangeErrorCode =
  | 'NOTHING_OPEN'
  | 'UNKNOWN_INSTALLMENT'
  | 'DUPLICATE_INSTALLMENT'
  | 'DUE_DATE_IN_PAST'
  | 'NO_CHANGE'
  | 'REDUCTION_NOT_POSITIVE'
  | 'REDUCTION_EXCEEDS_BALANCE';

export type PlanChangeError = { readonly code: PlanChangeErrorCode; readonly message: string };

const fail = (code: PlanChangeErrorCode, message: string): Result<never, PlanChangeError> => err({ code, message });

const bySeq = (a: PlanLine, b: PlanLine): number => a.seq - b.seq;

export const linesTotal = (lines: readonly PlanLine[]): bigint => lines.reduce((sum, l) => sum + l.amount, 0n);

// The open part of the plan in force, in seq order.
export const openLines = (installments: readonly CarryForwardInstallment[]): PlanLine[] => {
  const carry = carryForward(installments);
  return installments
    .filter((i) => !i.cancelled && i.paidAmount < i.amount)
    .map((i) => ({
      sourceInstallmentId: i.id,
      seq: i.seq,
      dueDate: carry.get(i.id)?.effectiveDueDate ?? i.dueDate,
      amount: i.amount - i.paidAmount,
    }))
    .sort(bySeq);
};

// §25 "Gecikmiş Bakiye": the open amount whose (effective) due date has
// passed. "Mevcut Bakiye" is linesTotal of the open lines.
export const overdueTotal = (lines: readonly PlanLine[], today: LocalDate): bigint =>
  lines.filter((l) => compareLocalDate(l.dueDate, today) < 0).reduce((sum, l) => sum + l.amount, 0n);

// ── Vade değiştirme ─────────────────────────────────────────────────────────

export type DueDateChangeLine = { readonly sourceInstallmentId: string; readonly dueDate: LocalDate };

// New dates for chosen open lines. Rules (client, 2026-11-01): only open
// lines; amounts never change, so Σ stays equal (INV-1); a date that changes
// may not be before today (an untouched overdue line may stay as it is);
// something must actually change. A change naming a line's current date is
// accepted and ignored. Result in seq order.
export const rescheduleLines = (lines: readonly PlanLine[], changes: readonly DueDateChangeLine[], today: LocalDate): Result<PlanLine[], PlanChangeError> => {
  if (lines.length === 0) return fail('NOTHING_OPEN', 'The file has no open installment');
  const ordered = [...lines].sort(bySeq);

  const wanted = new Map<string, LocalDate>();
  for (const c of changes) {
    if (wanted.has(c.sourceInstallmentId)) return fail('DUPLICATE_INSTALLMENT', `Installment ${c.sourceInstallmentId} is given twice`);
    wanted.set(c.sourceInstallmentId, c.dueDate);
  }
  for (const id of wanted.keys()) {
    if (!ordered.some((l) => l.sourceInstallmentId === id)) return fail('UNKNOWN_INSTALLMENT', `Installment ${id} is not an open installment of this plan`);
  }

  let changed = false;
  const next: PlanLine[] = [];
  for (const line of ordered) {
    const dueDate = wanted.get(line.sourceInstallmentId) ?? line.dueDate;
    if (compareLocalDate(dueDate, line.dueDate) !== 0) {
      changed = true;
      if (compareLocalDate(dueDate, today) < 0) return fail('DUE_DATE_IN_PAST', `Installment ${line.seq} cannot be moved to a date before today`);
    }
    next.push({ ...line, dueDate });
  }
  if (!changed) return fail('NO_CHANGE', 'No due date changes');
  return ok(next);
};

// The web's "kalan tüm taksitleri N gün / ay ertele" helper: one change per
// open line. A month shift keeps each line's day of month, clamped to the
// month's length (31 Jan + 1 month → 28/29 Feb), as plan generation does (§8).
export const shiftDueDates = (lines: readonly PlanLine[], unit: 'DAYS' | 'MONTHS', amount: number): DueDateChangeLine[] =>
  [...lines].sort(bySeq).map((l) => ({
    sourceInstallmentId: l.sourceInstallmentId,
    dueDate: unit === 'DAYS' ? addDays(l.dueDate, amount) : addMonthsWithAnchor(l.dueDate, amount, l.dueDate.day),
  }));

export type DueDateChangeApproval = {
  // The largest move of any changed line, in days: positive = later
  // (postponed), negative = everything moved earlier. null: nothing moved.
  readonly maxPostponementDays: number | null;
  // §34 "Belirli vade değişikliklerini onaylama" — the spec does not say
  // which; the system setting DUE_DATE_CHANGE_FREE_DAYS does (client,
  // 2026-11-01): a change that postpones every changed line by at most
  // freeDays days is applied without approval. Moving a date earlier never
  // needs approval. freeDays 0 → every postponement needs approval.
  readonly withinFreeDays: boolean;
};

export const classifyDueDateChange = (before: readonly PlanLine[], after: readonly PlanLine[], freeDays: number): DueDateChangeApproval => {
  const beforeById = new Map(before.map((l) => [l.sourceInstallmentId, l.dueDate]));
  let max: number | null = null;
  for (const line of after) {
    const was = beforeById.get(line.sourceInstallmentId);
    if (was === undefined) continue;
    const delta = daysBetween(was, line.dueDate);
    if (delta === 0) continue;
    max = max === null ? delta : Math.max(max, delta);
  }
  return { maxPostponementDays: max, withinFreeDays: max === null || max <= Math.max(0, freeDays) };
};

// Approval re-validates against the CURRENT open lines (client, 2026-11-01):
// a collection posted after the request may have closed some of the lines
// it names. Those changes are dropped; what is still open is rescheduled.
// Nothing left to change → NOTHING_OPEN / NO_CHANGE: the request is stale.
export const rebaseDueDateChange = (
  current: readonly PlanLine[],
  requested: readonly DueDateChangeLine[],
  today: LocalDate,
): Result<{ lines: PlanLine[]; dropped: string[] }, PlanChangeError> => {
  const open = new Set(current.map((l) => l.sourceInstallmentId));
  const kept = requested.filter((c) => open.has(c.sourceInstallmentId));
  const dropped = requested.filter((c) => !open.has(c.sourceInstallmentId)).map((c) => c.sourceInstallmentId);
  if (kept.length === 0) return fail('NO_CHANGE', 'Every installment this request names has been paid since');
  const result = rescheduleLines(current, kept, today);
  return result.ok ? ok({ lines: result.value, dropped }) : result;
};

// ── Borç azaltma ────────────────────────────────────────────────────────────

export type ReductionDistribution = 'BACKWARD' | 'PROPORTIONAL';

export type ReductionEffect = {
  readonly sourceInstallmentId: string;
  readonly seq: number;
  readonly before: bigint;
  readonly reduction: bigint;
  readonly after: bigint;
};

export type ReductionResult = {
  // The new version's lines: every open line with what is left of it; a
  // line reduced to zero is dropped (the plan gets shorter).
  readonly lines: PlanLine[];
  // One entry per open line, dropped ones included — the preview table.
  readonly effects: ReductionEffect[];
};

// 0 < amount ≤ open balance (client, 2026-11-01). Reducing the whole
// balance is allowed: the new version is empty and the file completes.
// BACKWARD (default): the last unpaid installment first, then backwards —
// near-term amounts the customer is budgeting for stay as they are.
// PROPORTIONAL: every open line shrinks by floor(X·aᵢ/T) kuruş; the kuruş
// left over by the rounding go on the last line (spilling backwards only if
// the last line is too small to take them), so Σ is exact and no line goes
// below zero.
export const reduceLines = (lines: readonly PlanLine[], amount: bigint, distribution: ReductionDistribution): Result<ReductionResult, PlanChangeError> => {
  if (lines.length === 0) return fail('NOTHING_OPEN', 'The file has no open installment');
  if (amount <= 0n) return fail('REDUCTION_NOT_POSITIVE', 'The reduction must be greater than zero');
  const total = linesTotal(lines);
  if (amount > total) return fail('REDUCTION_EXCEEDS_BALANCE', 'The reduction is larger than the open balance');

  const ordered = [...lines].sort(bySeq);
  const reductions = new Map<string, bigint>();

  if (distribution === 'BACKWARD') {
    let left = amount;
    for (let idx = ordered.length - 1; idx >= 0 && left > 0n; idx--) {
      const line = ordered[idx];
      if (line === undefined) continue;
      const take = line.amount < left ? line.amount : left;
      reductions.set(line.sourceInstallmentId, take);
      left -= take;
    }
  } else {
    let assigned = 0n;
    for (const line of ordered) {
      const share = (amount * line.amount) / total;
      reductions.set(line.sourceInstallmentId, share);
      assigned += share;
    }
    let leftover = amount - assigned;
    for (let idx = ordered.length - 1; idx >= 0 && leftover > 0n; idx--) {
      const line = ordered[idx];
      if (line === undefined) continue;
      const already = reductions.get(line.sourceInstallmentId) ?? 0n;
      const room = line.amount - already;
      const take = room < leftover ? room : leftover;
      reductions.set(line.sourceInstallmentId, already + take);
      leftover -= take;
    }
  }

  const effects = ordered.map((line) => {
    const reduction = reductions.get(line.sourceInstallmentId) ?? 0n;
    return { sourceInstallmentId: line.sourceInstallmentId, seq: line.seq, before: line.amount, reduction, after: line.amount - reduction };
  });
  const next = ordered
    .map((line) => ({ ...line, amount: line.amount - (reductions.get(line.sourceInstallmentId) ?? 0n) }))
    .filter((line) => line.amount > 0n);
  return ok({ lines: next, effects });
};

// ── Borç silme ──────────────────────────────────────────────────────────────

// The whole open balance, at the moment of approval: the new version is
// empty and the amount is what the WRITE_OFF ledger line credits.
export const writeOffLines = (lines: readonly PlanLine[]): Result<{ amount: bigint; lines: PlanLine[] }, PlanChangeError> => {
  const amount = linesTotal(lines);
  if (amount <= 0n) return fail('NOTHING_OPEN', 'The file has no open balance to write off');
  return ok({ amount, lines: [] });
};

// ── Tahsilat iptali after a plan change (COLLECTION_REVERSAL) ──────────────

export type ReinstatedAmount = {
  // The installment the cancelled collection had paid (on a superseded
  // version), its seq and contractual due date, and how much it had paid.
  readonly sourceInstallmentId: string;
  readonly seq: number;
  readonly originalDueDate: LocalDate;
  readonly amount: bigint;
};

// §16 cancellation of a collection posted against a superseded version:
// what it paid is owed again, on a new version (client, 2026-11-01). Lines
// are matched by seq (every version keeps its installments' seq):
//   - the plan in force still has that installment open → the amount is
//     added to that line, which keeps its (current, agreed) due date;
//   - otherwise → a new line for the amount, due today, or on the original
//     due date if that is later.
// Result in seq order; Σ = Σ current + Σ reinstated, exactly.
export const reinstateLines = (current: readonly PlanLine[], reinstated: readonly ReinstatedAmount[], today: LocalDate): PlanLine[] => {
  const bySeqMap = new Map<number, PlanLine>(current.map((l) => [l.seq, l]));
  for (const r of reinstated) {
    if (r.amount <= 0n) continue;
    const existing = bySeqMap.get(r.seq);
    if (existing) {
      bySeqMap.set(r.seq, { ...existing, amount: existing.amount + r.amount });
    } else {
      const dueDate = compareLocalDate(r.originalDueDate, today) > 0 ? r.originalDueDate : today;
      bySeqMap.set(r.seq, { sourceInstallmentId: r.sourceInstallmentId, seq: r.seq, dueDate, amount: r.amount });
    }
  }
  return [...bySeqMap.values()].sort(bySeq);
};

// ── Totals of a change (§9 preview, §41.12 "Taksit toplamı ile dosya
// toplamı birbirini tutmalıdır") ────────────────────────────────────────────

export type ChangeTotals = {
  readonly oldTotal: bigint;
  readonly newTotal: bigint;
  // oldTotal − newTotal: what left the plan (reduction / write-off amount).
  readonly difference: bigint;
  // INV-1 on the result: the new total is exactly the old one less the
  // amount the change is allowed to remove (0 for a vade change).
  readonly totalsMatch: boolean;
};

export const changeTotals = (oldLines: readonly PlanLine[], newLines: readonly PlanLine[], expectedRemoved: bigint): ChangeTotals => {
  const oldTotal = linesTotal(oldLines);
  const newTotal = linesTotal(newLines);
  return { oldTotal, newTotal, difference: oldTotal - newTotal, totalsMatch: oldTotal - expectedRemoved === newTotal && newTotal >= 0n };
};
