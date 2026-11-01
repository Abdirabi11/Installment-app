import type { ApplyAdvanceResult, CustomerAdvances } from './advance-types';
import { apiClient } from './api-client';
import { idempotencyHeaders } from './idempotency';
import { withConfirmPassword } from './password-confirmation';

// The customer's advance balances (per currency) and history — the real
// figure a refund or an application draws on. Read-only; the engine
// re-checks the balance under its lock (422 INSUFFICIENT_ADVANCE_BALANCE).
export const customerAdvancesKey = (customerId: string) => ['customer-advances', customerId] as const;

export const getCustomerAdvances = async (customerId: string): Promise<CustomerAdvances> =>
  (await apiClient.get<CustomerAdvances>(`/customers/${customerId}/advances`)).data;

// APPLY_ADVANCE (§13.2 — the posting tier, no permission).
export const applyAdvance = async (
  input: { advanceId: string; fileId: string; amount: string },
  idempotencyKey: string,
  confirmPassword?: string,
): Promise<ApplyAdvanceResult> =>
  (await apiClient.post<ApplyAdvanceResult>('/advances/apply', withConfirmPassword(input, confirmPassword), idempotencyHeaders(idempotencyKey))).data;
