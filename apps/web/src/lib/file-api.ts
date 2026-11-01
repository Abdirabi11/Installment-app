import type { CreateFileInput } from '@alacak-takip/shared';

import { apiClient } from './api-client';
import { idempotencyHeaders } from './idempotency';
import { withConfirmPassword } from './password-confirmation';
import type { FileSearchParams, FileSearchResult, ReceivableFileItem } from './file-types';

export const searchFiles = async (params: FileSearchParams): Promise<FileSearchResult> => {
  const response = await apiClient.get<FileSearchResult>('/files', { params });
  return response.data;
};

export const getFile = async (id: string): Promise<ReceivableFileItem> => {
  const response = await apiClient.get<ReceivableFileItem>(`/files/${id}`);
  return response.data;
};

// createFileSchema's totalAmount/downPayment are minorUnitsSchema — a
// string of digits that the server BigInts itself (see
// packages/shared/src/schemas/file.ts) — CreateFileInput's inferred type is
// already `bigint` (the schema's parsed *output*), so callers building this
// payload pass the same digit-string wire format everything else on this
// API uses; JSON.stringify can't carry a bigint at all, so this endpoint
// couldn't accept CreateFileInput's own inferred shape verbatim either way.
// currency is also overridden to a plain string: createFileSchema's
// currencySchema is a branded type (packages/shared/src/money/currency.ts)
// that only exists to catch mistakes inside a single process's type-checker
// — it carries no runtime representation, so there is nothing to preserve
// across a JSON request body; the server re-validates the ISO code with the
// same schema regardless of what type this client-side request carries.
export type CreateFileRequest = Omit<CreateFileInput, 'totalAmount' | 'downPayment' | 'currency'> & {
  currency: string;
  totalAmount: string;
  downPayment?: string;
};

export const createFile = async (input: CreateFileRequest, idempotencyKey: string): Promise<ReceivableFileItem> => {
  const response = await apiClient.post<ReceivableFileItem>('/files', input, idempotencyHeaders(idempotencyKey));
  return response.data;
};

// POST /files/:id/cancel — a file opened by mistake (DRAFT: anyone who
// works files; ACTIVE: FILE_CLOSE, and only with no live collections).
export type CancelFileResult = { fileId: string; status: 'CANCELLED'; fromStatus: 'DRAFT' | 'ACTIVE'; closedAt: string };
export const cancelFile = async (id: string, reason: string, idempotencyKey: string, confirmPassword?: string): Promise<CancelFileResult> => {
  const response = await apiClient.post<CancelFileResult>(`/files/${id}/cancel`, withConfirmPassword({ reason }, confirmPassword), idempotencyHeaders(idempotencyKey));
  return response.data;
};
