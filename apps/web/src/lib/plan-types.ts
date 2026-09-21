import type { IntervalTypeInput, LocalDateInput, PaymentMethodInput, PlanTypeInput } from '@alacak-takip/shared';

// Mirrors prisma/schema.prisma's InstallmentStatus enum — a cache column,
// not part of any request schema in packages/shared, so it's declared here
// rather than imported.
export type InstallmentStatusValue =
  | 'PENDING'
  | 'DUE_TODAY'
  | 'PAID'
  | 'PAID_EARLY'
  | 'PARTIAL'
  | 'PARTIAL_OVERDUE'
  | 'OVERDUE'
  | 'CANCELLED';

// Mirrors packages/api/src/services/plan.service.ts's PlanDto.
export type PlanInstallment = {
  id: string;
  seq: number;
  dueDate: string;
  amount: string;
  paidAmount: string;
  status: InstallmentStatusValue;
};

export type Plan = {
  id: string;
  fileId: string;
  version: number;
  planType: PlanTypeInput;
  intervalType: IntervalTypeInput;
  fixedDueDay: number | null;
  installmentCount: number;
  status: string;
  activatedAt: string | null;
  installments: PlanInstallment[];
};

// createPlanSchema's customLines/amount are LocalDate/bigint (parsed output
// shapes) — the wire request carries the same digit-string minor-units
// convention as CreateFileRequest (file-api.ts), never a JSON number.
export type CreatePlanRequest = {
  planType: PlanTypeInput;
  count: number;
  intervalType: IntervalTypeInput;
  firstDueDate: LocalDateInput;
  fixedDueDay?: number;
  customLines?: Array<{ dueDate: LocalDateInput; amount: string }>;
};

export type ActivatePlanRequest = {
  downPaymentMethod?: PaymentMethodInput;
  downPaymentAccountId?: string;
};
