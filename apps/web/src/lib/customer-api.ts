import type { CreateCustomerInput, UpdateCustomerInput } from '@alacak-takip/shared';

import { apiClient } from './api-client';
import { idempotencyHeaders } from './idempotency';
import type { CustomerDetail, CustomerSearchParams, CustomerSearchResult } from './customer-types';

// Identity-number lookups go in a POST body, never the URL (KVKK: URLs end
// up in access logs and browser history); everything else stays a GET.
export const searchCustomers = async (params: CustomerSearchParams): Promise<CustomerSearchResult> => {
  const byIdentifier = params.nationalId !== undefined || params.passportNo !== undefined || params.taxNo !== undefined;
  const response = byIdentifier
    ? await apiClient.post<CustomerSearchResult>('/customers/search', params)
    : await apiClient.get<CustomerSearchResult>('/customers', { params });
  return response.data;
};

export const getCustomer = async (id: string): Promise<CustomerDetail> => {
  const response = await apiClient.get<CustomerDetail>(`/customers/${id}`);
  return response.data;
};

export const createCustomer = async (input: CreateCustomerInput, idempotencyKey: string): Promise<CustomerDetail> => {
  const response = await apiClient.post<CustomerDetail>('/customers', input, idempotencyHeaders(idempotencyKey));
  return response.data;
};

export const updateCustomer = async (id: string, input: UpdateCustomerInput, idempotencyKey: string): Promise<CustomerDetail> => {
  const response = await apiClient.patch<CustomerDetail>(`/customers/${id}`, input, idempotencyHeaders(idempotencyKey));
  return response.data;
};
