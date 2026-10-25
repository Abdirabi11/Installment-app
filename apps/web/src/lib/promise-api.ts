import type { ChannelInput, LocalDateInput } from '@alacak-takip/shared';

import { apiClient } from './api-client';
import { idempotencyHeaders } from './idempotency';
import type { PaymentPromise, PromiseSearchParams, PromiseSearchResult } from './promise-types';

export const searchPromises = async (params: PromiseSearchParams): Promise<PromiseSearchResult> => {
  const response = await apiClient.get<PromiseSearchResult>('/promises', { params });
  return response.data;
};


export type CreatePromiseRequest = {
  customerId: string;
  fileId?: string;
  interviewAt: LocalDateInput;
  promisedAt: LocalDateInput;
  amount: string;
  currency: string;
  channel: ChannelInput;
  note?: string;
};

export const createPromise = async (input: CreatePromiseRequest, idempotencyKey: string): Promise<PaymentPromise> =>
  (await apiClient.post<PaymentPromise>('/promises', input, idempotencyHeaders(idempotencyKey))).data;



export const cancelPromise = async (id: string, note: string, idempotencyKey: string): Promise<PaymentPromise> =>
  (await apiClient.patch<PaymentPromise>(`/promises/${id}`, { status: 'CANCELLED', note }, idempotencyHeaders(idempotencyKey))).data;
