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
  
  
  
  readonly firstAllocationDate: LocalDate | null;
  readonly today: LocalDate;
  readonly cancelled: boolean;
};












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

  
  
  
  if (input.firstAllocationDate && compareLocalDate(input.firstAllocationDate, input.dueDate) < 0) {
    return 'PAID_EARLY';
  }
  return 'PAID';
};
