import { err, ok, type Result } from '../result.js';
import { compareLocalDate, type LocalDate } from '../schedule/localDate.js';

export type InstallmentSnapshot = {
  readonly id: string;
  readonly seq: number;
  readonly dueDate: LocalDate;
  readonly amount: bigint;
  readonly paidAmount: bigint;
};

export type AllocationMode =
  | { readonly kind: 'AUTO' }
  | { readonly kind: 'TARGETED'; readonly installmentId: string }
  | { readonly kind: 'MANUAL'; readonly splits: readonly { readonly installmentId: string; readonly amount: bigint }[] };

export type AllocationLine = { readonly installmentId: string; readonly amount: bigint };

export type AllocationWarningCode = 'WARN_OLDER_OVERDUE_EXISTS';
export type AllocationWarning = { readonly code: AllocationWarningCode; readonly message: string };

export type AllocationResult = {
  readonly allocations: readonly AllocationLine[];
  readonly remainder: bigint;
  readonly warnings: readonly AllocationWarning[];
};

export type AllocationErrorCode =
  | 'NEGATIVE_AMOUNT'
  | 'ZERO_AMOUNT'
  | 'INSTALLMENT_NOT_FOUND'
  | 'MANUAL_SPLITS_EMPTY'
  | 'MANUAL_SPLIT_SUM_MISMATCH' 
  | 'MANUAL_SPLIT_EXCEEDS_REMAINING' 
  | 'MANUAL_SPLIT_NON_POSITIVE'
  | 'MANUAL_SPLIT_DUPLICATE_INSTALLMENT';

export type AllocationError = { readonly code: AllocationErrorCode; readonly message: string };

const remainingOf = (i: InstallmentSnapshot): bigint => i.amount - i.paidAmount;




const autoFill = (
  amount: bigint,
  installments: readonly InstallmentSnapshot[],
): { allocations: AllocationLine[]; remainder: bigint } => {
  const open = installments
    .filter((i) => remainingOf(i) > 0n)
    .slice()
    .sort((a, b) => compareLocalDate(a.dueDate, b.dueDate) || a.seq - b.seq);

  const allocations: AllocationLine[] = [];
  let left = amount;
  for (const i of open) {
    if (left <= 0n) break;
    const cap = remainingOf(i);
    const take = left < cap ? left : cap;
    if (take > 0n) {
      allocations.push({ installmentId: i.id, amount: take });
      left -= take;
    }
  }
  return { allocations, remainder: left };
};


export const allocate = (
  amount: bigint,
  installments: readonly InstallmentSnapshot[],
  mode: AllocationMode,
  today: LocalDate,
): Result<AllocationResult, AllocationError> => {
  if (amount < 0n) {
    return err({ code: 'NEGATIVE_AMOUNT', message: 'amount cannot be negative' });
  }
  if (amount === 0n) {
    return err({ code: 'ZERO_AMOUNT', message: 'amount must be positive' });
  }

  switch (mode.kind) {
    case 'AUTO': {
      const { allocations, remainder } = autoFill(amount, installments);
      return ok({ allocations, remainder, warnings: [] });
    }

    case 'TARGETED': {
      const target = installments.find((i) => i.id === mode.installmentId);
      if (!target) {
        return err({ code: 'INSTALLMENT_NOT_FOUND', message: `Installment ${mode.installmentId} not found` });
      }

      const targetCap = remainingOf(target);
      const targetAmount = amount < targetCap ? amount : targetCap;
      const excess = amount - targetAmount;

      const targetLine: AllocationLine[] = targetAmount > 0n ? [{ installmentId: target.id, amount: targetAmount }] : [];

      let cascadeAllocations: AllocationLine[] = [];
      let remainder = 0n;
      if (excess > 0n) {
        
        
        
        const adjusted = installments.map((i) =>
          i.id === target.id ? { ...i, paidAmount: i.paidAmount + targetAmount } : i,
        );
        const cascade = autoFill(excess, adjusted);
        cascadeAllocations = cascade.allocations;
        remainder = cascade.remainder;
      }

      
      
      const olderOverdueExists = installments.some(
        (i) =>
          i.id !== target.id &&
          remainingOf(i) > 0n &&
          compareLocalDate(i.dueDate, target.dueDate) < 0 &&
          compareLocalDate(i.dueDate, today) < 0,
      );
      const warnings: AllocationWarning[] = olderOverdueExists
        ? [
            {
              code: 'WARN_OLDER_OVERDUE_EXISTS',
              message: 'An older overdue installment exists and was not targeted',
            },
          ]
        : [];

      return ok({ allocations: [...targetLine, ...cascadeAllocations], remainder, warnings });
    }

    case 'MANUAL': {
      if (mode.splits.length === 0) {
        return err({ code: 'MANUAL_SPLITS_EMPTY', message: 'splits must be non-empty' });
      }

      const seen = new Set<string>();
      for (const split of mode.splits) {
        if (split.amount <= 0n) {
          return err({ code: 'MANUAL_SPLIT_NON_POSITIVE', message: 'Every split amount must be positive' });
        }
        if (seen.has(split.installmentId)) {
          return err({
            code: 'MANUAL_SPLIT_DUPLICATE_INSTALLMENT',
            message: `Duplicate split for installment ${split.installmentId}`,
          });
        }
        seen.add(split.installmentId);

        const installment = installments.find((i) => i.id === split.installmentId);
        if (!installment) {
          return err({ code: 'INSTALLMENT_NOT_FOUND', message: `Installment ${split.installmentId} not found` });
        }
        if (split.amount > remainingOf(installment)) {
          
          return err({
            code: 'MANUAL_SPLIT_EXCEEDS_REMAINING',
            message: `Split for installment ${split.installmentId} exceeds its remaining debt`,
          });
        }
      }

      const sum = mode.splits.reduce((s, sp) => s + sp.amount, 0n);
      if (sum !== amount) {
        
        return err({
          code: 'MANUAL_SPLIT_SUM_MISMATCH',
          message: `Splits sum to ${sum} but amount is ${amount}`,
        });
      }

      return ok({
        allocations: mode.splits.map((s) => ({ installmentId: s.installmentId, amount: s.amount })),
        remainder: 0n,
        warnings: [],
      });
    }
  }
};
