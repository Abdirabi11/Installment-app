import type { ChannelInput, PromiseStatusInput } from '@alacak-takip/shared';
import type { ListFilterParams } from './list-filters';

// Mirrors packages/api/src/services/promise.service.ts's PromiseDto.
export type PaymentPromise = {
  id: string;
  customerId: string;
  fileId: string | null;
  interviewAt: string;
  promisedAt: string;
  amount: string;
  currency: string;
  channel: ChannelInput;
  status: PromiseStatusInput;
  keptAmount: string;
  evaluatedAt: string | null;
  note: string | null;
  // Sorumlu Personel (§23) and the token an edit sends back (409
  // PROMISE_CHANGED when someone changed it meanwhile).
  ownerId: string;
  updatedAt: string;
  // Edited at least once — the "Düzenlendi" badge.
  edited: boolean;
  customerName: string;
  branchId: string;
};

export type PromiseSearchResult = {
  items: PaymentPromise[];
  total: number;
  page: number;
  pageSize: number;
};

export type PromiseSearchParams = ListFilterParams & {
  customerId?: string;
  fileId?: string;
  status?: PromiseStatusInput;
  page?: number;
  pageSize?: number;
};
