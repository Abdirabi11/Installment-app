import type { IntervalTypeInput, LocalDateInput, PaymentMethodInput, PlanTypeInput } from '@alacak-takip/shared';




export type InstallmentStatusValue =
  | 'PENDING'
  | 'DUE_TODAY'
  | 'PAID'
  | 'PAID_EARLY'
  | 'PARTIAL'
  | 'PARTIAL_OVERDUE'
  | 'OVERDUE'
  | 'CANCELLED';


export type PlanInstallment = {
  id: string;
  seq: number;
  dueDate: string;
  amount: string;
  paidAmount: string;
  status: InstallmentStatusValue;
  
  
  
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
  installments: PlanInstallment[];
};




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
