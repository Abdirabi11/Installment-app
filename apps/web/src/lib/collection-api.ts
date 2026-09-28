import type { QueryClient } from '@tanstack/react-query';

import { apiClient } from './api-client';
import type {
  CancelCollectionResult,
  CollectionDto,
  CollectionSearchParams,
  CollectionSearchResult,
  PostCollectionRequest,
} from './collection-types';

export const searchCollections = async (params: CollectionSearchParams): Promise<CollectionSearchResult> => {
  const response = await apiClient.get<CollectionSearchResult>('/collections', { params });
  return response.data;
};

// Idempotency-Key (INV-13) is a request header, not a body field —
// idempotencyKeyHeaderSchema (packages/shared) validates it as
// 'idempotency-key' before the body schema even runs.
export const postCollection = async (fileId: string, input: PostCollectionRequest, idempotencyKey: string): Promise<CollectionDto> => {
  const response = await apiClient.post<CollectionDto>(`/files/${fileId}/collections`, input, {
    headers: { 'Idempotency-Key': idempotencyKey },
  });
  return response.data;
};

export const cancelCollection = async (
  collectionId: string,
  reason: string,
  idempotencyKey: string,
): Promise<CancelCollectionResult> => {
  const response = await apiClient.post<CancelCollectionResult>(
    `/collections/${collectionId}/cancel`,
    { reason },
    { headers: { 'Idempotency-Key': idempotencyKey } },
  );
  return response.data;
};

// A posting (or cancellation) changes the file's installments, its
// statement, the collection list, the customer's file list and the
// dashboard figures — everything that shows money for this file.
export const invalidateAfterCollectionChange = async (queryClient: QueryClient, fileId: string): Promise<void> => {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ['plan', fileId] }),
    queryClient.invalidateQueries({ queryKey: ['file', fileId] }),
    queryClient.invalidateQueries({ predicate: (q) => q.queryKey[0] === 'statement' && q.queryKey.includes(fileId) }),
    queryClient.invalidateQueries({ queryKey: ['collections'] }),
    queryClient.invalidateQueries({ queryKey: ['files'] }),
    queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
  ]);
};
