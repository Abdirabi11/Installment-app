import type { ChannelInput, LocalDateInput, PromiseHistoryEntry } from '@alacak-takip/shared';

import { apiClient } from './api-client';
import { idempotencyHeaders } from './idempotency';
import type { PaymentPromise, PromiseSearchParams, PromiseSearchResult } from './promise-types';

export const searchPromises = async (params: PromiseSearchParams): Promise<PromiseSearchResult> => {
  const response = await apiClient.get<PromiseSearchResult>('/promises', { params });
  return response.data;
};

// §13.2 "Add interaction / promise". amount: minor-unit string.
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

// The only manual transition (§8): PENDING → CANCELLED. KEPT, PARTIALLY_KEPT
// and BROKEN are set by the evaluator from the money actually collected.
// §23 edit: only the fields that change, the updatedAt the screen loaded,
// and the reason (§36 Açıklama). Status is never sent — the system sets it.
export type EditPromiseRequest = {
  updatedAt: string;
  editReason: string;
  promisedAt?: LocalDateInput;
  amount?: string;
  interviewAt?: LocalDateInput;
  channel?: ChannelInput;
  ownerId?: string;
  note?: string | null;
};

export const editPromise = async (id: string, input: EditPromiseRequest, idempotencyKey: string): Promise<PaymentPromise> =>
  (await apiClient.patch<PaymentPromise>(`/promises/${id}`, input, idempotencyHeaders(idempotencyKey))).data;

export const getPromiseHistory = async (id: string): Promise<PromiseHistoryEntry[]> =>
  (await apiClient.get<{ items: PromiseHistoryEntry[] }>(`/promises/${id}/history`)).data.items;

export const cancelPromise = async (id: string, note: string, idempotencyKey: string): Promise<PaymentPromise> =>
  (await apiClient.patch<PaymentPromise>(`/promises/${id}`, { status: 'CANCELLED', note }, idempotencyHeaders(idempotencyKey))).data;
