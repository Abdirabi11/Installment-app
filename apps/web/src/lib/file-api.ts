import type { CreateFileInput } from '@alacak-takip/shared';

import { apiClient } from './api-client';
import { idempotencyHeaders } from './idempotency';
import type { FileSearchParams, FileSearchResult, ReceivableFileItem } from './file-types';

export const searchFiles = async (params: FileSearchParams): Promise<FileSearchResult> => {
  const response = await apiClient.get<FileSearchResult>('/files', { params });
  return response.data;
};

export const getFile = async (id: string): Promise<ReceivableFileItem> => {
  const response = await apiClient.get<ReceivableFileItem>(`/files/${id}`);
  return response.data;
};














export type CreateFileRequest = Omit<CreateFileInput, 'totalAmount' | 'downPayment' | 'currency'> & {
  currency: string;
  totalAmount: string;
  downPayment?: string;
};

export const createFile = async (input: CreateFileRequest, idempotencyKey: string): Promise<ReceivableFileItem> => {
  const response = await apiClient.post<ReceivableFileItem>('/files', input, idempotencyHeaders(idempotencyKey));
  return response.data;
};



export type CancelFileResult = { fileId: string; status: 'CANCELLED'; fromStatus: 'DRAFT' | 'ACTIVE'; closedAt: string };
export const cancelFile = async (id: string, reason: string, idempotencyKey: string): Promise<CancelFileResult> => {
  const response = await apiClient.post<CancelFileResult>(`/files/${id}/cancel`, { reason }, idempotencyHeaders(idempotencyKey));
  return response.data;
};
