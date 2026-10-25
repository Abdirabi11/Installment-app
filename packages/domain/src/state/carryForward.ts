import { compareLocalDate, type LocalDate } from '../schedule/localDate.js';


































export type CarryForwardInstallment = {
  readonly id: string;
  readonly seq: number;
  readonly dueDate: LocalDate;
  readonly amount: bigint;
  readonly paidAmount: bigint;
  readonly cancelled: boolean;
};

export type CarryForwardEntry = {
  
  
  readonly effectiveDueDate: LocalDate;
  
  readonly carriedToId: string | null;
  readonly carriedToSeq: number | null;
  readonly carriedOut: bigint;
  
  readonly carriedIn: bigint;
};

const isOpen = (i: CarryForwardInstallment): boolean => i.paidAmount < i.amount;
const isPartial = (i: CarryForwardInstallment): boolean => i.paidAmount > 0n && i.paidAmount < i.amount;

const allocationOrder = (a: CarryForwardInstallment, b: CarryForwardInstallment): number =>
  compareLocalDate(a.dueDate, b.dueDate) || a.seq - b.seq;



export const carryForward = (installments: readonly CarryForwardInstallment[]): Map<string, CarryForwardEntry> => {
  const ordered = installments.filter((i) => !i.cancelled).sort(allocationOrder);

  const targetIndex: (number | null)[] = ordered.map(() => null);
  
  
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
