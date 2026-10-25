import type { ApplyAdvanceResult, CustomerAdvances } from './advance-types';
import { apiClient } from './api-client';
import { idempotencyHeaders } from './idempotency';




export const customerAdvancesKey = (customerId: string) => ['customer-advances', customerId] as const;

export const getCustomerAdvances = async (customerId: string): Promise<CustomerAdvances> =>
  (await apiClient.get<CustomerAdvances>(`/customers/${customerId}/advances`)).data;


export const applyAdvance = async (
  input: { advanceId: string; fileId: string; amount: string },
  idempotencyKey: string,
): Promise<ApplyAdvanceResult> => (await apiClient.post<ApplyAdvanceResult>('/advances/apply', input, idempotencyHeaders(idempotencyKey))).data;
