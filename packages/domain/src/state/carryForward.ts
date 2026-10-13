import { compareLocalDate, type LocalDate } from '../schedule/localDate.js';

// Devreden Bakiye — carry-forward of an underpaid installment (client,
// 2026-10). §8.1.
//
// When an installment is partly paid (0 < paid < amount) and a later
// installment of the plan is still open, its unpaid remainder is carried
// forward: it is owed together with that later installment and falls due
// on that installment's date. 20.000 ₺ due, 18.000 ₺ paid → 2.000 ₺ moves
// to the next installment, which now reads 22.000 ₺.
//
// Nothing in the ledger moves. Amounts, allocations and contractual due
// dates stay exactly as posted (INV-3, INV-4, INV-6): the carry is a
// derived view, recomputed from (amount, paidAmount, dueDate) every time
// they change, so a cancelled collection undoes it by itself. Only the
// effective due date is cached on the installment (Installment.
// effectiveDueDate, like status) — status and aging read it, so a carried
// remainder is not overdue until the installment it moved to is.
//
// AUTO allocation keeps paying the oldest open remainder first, so the next
// 22.000 ₺ payment closes the carried 2.000 ₺ and the 20.000 ₺ alike.
//
// Rules, over the plan's non-cancelled installments in (dueDate, seq)
// order — the allocation order:
//   - only a partly paid installment carries; an untouched one (paid 0) is
//     plainly overdue once its date passes, and a fully paid one owes
//     nothing;
//   - the remainder goes to the next installment that is open and has
//     received nothing (paid 0). Partly paid installments in between carry
//     too, to the same target;
//   - with no untouched open installment after it, the remainder goes to
//     the last open installment after it; with no open installment after it
//     at all (it is the last one owed), nothing carries and it keeps its
//     own date.

export type CarryForwardInstallment = {
  readonly id: string;
  readonly seq: number;
  readonly dueDate: LocalDate;
  readonly amount: bigint;
  readonly paidAmount: bigint;
  readonly cancelled: boolean;
};

export type CarryForwardEntry = {
  // The date this installment's open remainder falls due: the target's due
  // date when carried, its own otherwise.
  readonly effectiveDueDate: LocalDate;
  // Carried out: the installment the remainder moved to, and how much.
  readonly carriedToId: string | null;
  readonly carriedToSeq: number | null;
  readonly carriedOut: bigint;
  // Carried in: remainders of earlier installments now owed with this one.
  readonly carriedIn: bigint;
};

const isOpen = (i: CarryForwardInstallment): boolean => i.paidAmount < i.amount;
const isPartial = (i: CarryForwardInstallment): boolean => i.paidAmount > 0n && i.paidAmount < i.amount;

const allocationOrder = (a: CarryForwardInstallment, b: CarryForwardInstallment): number =>
  compareLocalDate(a.dueDate, b.dueDate) || a.seq - b.seq;

// One entry per installment given (cancelled ones keep their own date and
// take no part in a carry).
export const carryForward = (installments: readonly CarryForwardInstallment[]): Map<string, CarryForwardEntry> => {
  const ordered = installments.filter((i) => !i.cancelled).sort(allocationOrder);

  const targetIndex: (number | null)[] = ordered.map(() => null);
  // Walk backwards, remembering the first untouched open installment and
  // the last open installment seen after the current position.
  let nextUntouched: number | null = null;
  let lastOpen: number | null = null;
  for (let idx = ordered.length - 1; idx >= 0; idx--) {
    const inst = ordered[idx];
    if (inst === undefined) continue;
    if (isPartial(inst)) targetIndex[idx] = nextUntouched ?? lastOpen;
    if (isOpen(inst)) {
      lastOpen ??= idx;
      if (inst.paidAmount === 0n) nextUntouched = idx;
    }
  }

  const carriedIn = ordered.map(() => 0n);
  ordered.forEach((inst, idx) => {
    const target = targetIndex[idx];
    if (target !== null && target !== undefined) carriedIn[target] = (carriedIn[target] ?? 0n) + (inst.amount - inst.paidAmount);
  });

  const result = new Map<string, CarryForwardEntry>();
  ordered.forEach((inst, idx) => {
    const t = targetIndex[idx];
    const target = t === null || t === undefined ? undefined : ordered[t];
    result.set(inst.id, {
      effectiveDueDate: target?.dueDate ?? inst.dueDate,
      carriedToId: target?.id ?? null,
      carriedToSeq: target?.seq ?? null,
      carriedOut: target ? inst.amount - inst.paidAmount : 0n,
      carriedIn: carriedIn[idx] ?? 0n,
    });
  });
  for (const inst of installments) {
    if (inst.cancelled) {
      result.set(inst.id, { effectiveDueDate: inst.dueDate, carriedToId: null, carriedToSeq: null, carriedOut: 0n, carriedIn: 0n });
    }
  }
  return result;
};
