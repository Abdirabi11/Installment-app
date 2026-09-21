import type { CreateCustomerInput, UpdateCustomerInput } from '@alacak-takip/shared';

import { apiClient } from './api-client';
import type { CustomerDetail, CustomerSearchParams, CustomerSearchResult } from './customer-types';

export const searchCustomers = async (params: CustomerSearchParams): Promise<CustomerSearchResult> => {
  const response = await apiClient.get<CustomerSearchResult>('/customers', { params });
  return response.data;
};

export const getCustomer = async (id: string): Promise<CustomerDetail> => {
  const response = await apiClient.get<CustomerDetail>(`/customers/${id}`);
  return response.data;
};

export const createCustomer = async (input: CreateCustomerInput): Promise<CustomerDetail> => {
  const response = await apiClient.post<CustomerDetail>('/customers', input);
  return response.data;
};

export const updateCustomer = async (id: string, input: UpdateCustomerInput): Promise<CustomerDetail> => {
  const response = await apiClient.patch<CustomerDetail>(`/customers/${id}`, input);
  return response.data;
};
