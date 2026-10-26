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
