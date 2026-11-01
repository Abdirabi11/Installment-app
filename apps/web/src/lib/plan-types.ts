import type { IntervalTypeInput, LocalDateInput, PaymentMethodInput, PlanChangeKind, PlanTypeInput } from '@alacak-takip/shared';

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
  // §8.1 Devreden Bakiye (minor units): carriedOut > 0 — this installment's
  // unpaid remainder moved to installment carriedToSeq and falls due on
  // carriedDueDate; carriedIn — earlier remainders owed with this one.
  carriedToSeq: number | null;
  carriedDueDate: string | null;
  carriedOut: string;
  carriedIn: string;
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
  // What created this version (§24): INITIAL or a change.
  changeKind: PlanChangeKind;
  installments: PlanInstallment[];
};

// GET /files/:fileId/plans — the file history (plan.service PlanVersionDto).
export type PlanVersion = Plan & {
  changeReason: string | null;
  changedBy: { id: string; fullName: string | null } | null;
  supersedesId: string | null;
  changeRequest: {
    id: string;
    kind: string;
    status: string;
    reason: string;
    requestedBy: { id: string; fullName: string | null };
    requestedAt: string;
    decidedBy: { id: string; fullName: string | null } | null;
    decidedAt: string | null;
  } | null;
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
