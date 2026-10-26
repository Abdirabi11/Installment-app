import { compareLocalDate, type LocalDate } from '../schedule/localDate.js';

export type InstallmentStatus =
  | 'PENDING'
  | 'DUE_TODAY'
  | 'PAID'
  | 'PAID_EARLY'
  | 'PARTIAL'
  | 'PARTIAL_OVERDUE'
  | 'OVERDUE'
  | 'CANCELLED';

export type DeriveInstallmentStatusInput = {
  readonly amount: bigint;
  readonly paidAmount: bigint;
  readonly dueDate: LocalDate;
  // Date of the earliest allocation ever applied to this installment, or
  // null if it has never received one. Only consulted once fully paid, to
  // distinguish PAID from PAID_EARLY.
  readonly firstAllocationDate: LocalDate | null;
  readonly today: LocalDate;
  readonly cancelled: boolean;
};

// Installment status is derived, the column is a cache — §8. Pure: no I/O,
// no Date.now(). The caller supplies `today` and `firstAllocationDate`.
//
//   cancelled                            → CANCELLED
//   paid == 0   && due >  today          → PENDING
//   paid == 0   && due == today          → DUE_TODAY
//   paid == 0   && due <  today          → OVERDUE
//   0 < paid < amount && due >= today    → PARTIAL
//   0 < paid < amount && due <  today    → PARTIAL_OVERDUE
//   paid == amount && firstAlloc < due   → PAID_EARLY
//   paid == amount                       → PAID
export const deriveInstallmentStatus = (input: DeriveInstallmentStatusInput): InstallmentStatus => {
  if (input.cancelled) {
    return 'CANCELLED';
  }

  const dueVsToday = compareLocalDate(input.dueDate, input.today);

  if (input.paidAmount === 0n) {
    if (dueVsToday > 0) return 'PENDING';
    if (dueVsToday === 0) return 'DUE_TODAY';
    return 'OVERDUE';
  }

  if (input.paidAmount < input.amount) {
    return dueVsToday >= 0 ? 'PARTIAL' : 'PARTIAL_OVERDUE';
  }

  // paidAmount >= amount — fully paid (>= is a defensive guard; overpayment
  // beyond `amount` should never reach an installment given INV-3, but the
  // status derivation stays correct either way).
  if (input.firstAllocationDate && compareLocalDate(input.firstAllocationDate, input.dueDate) < 0) {
    return 'PAID_EARLY';
  }
  return 'PAID';
};
