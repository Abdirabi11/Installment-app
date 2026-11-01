import type { QueryClient } from '@tanstack/react-query';

import { apiClient } from './api-client';
import { withConfirmPassword } from './password-confirmation';
import type {
  CancelCollectionResult,
  CollectionDetail,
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
// confirmPassword: only for an OFFSET remainder (an advance application).
export const postCollection = async (
  fileId: string,
  input: PostCollectionRequest,
  idempotencyKey: string,
  confirmPassword?: string,
): Promise<CollectionDto> => {
  const response = await apiClient.post<CollectionDto>(`/files/${fileId}/collections`, withConfirmPassword(input, confirmPassword), {
    headers: { 'Idempotency-Key': idempotencyKey },
  });
  return response.data;
};

export const cancelCollection = async (
  collectionId: string,
  reason: string,
  idempotencyKey: string,
  confirmPassword?: string,
): Promise<CancelCollectionResult> => {
  const response = await apiClient.post<CancelCollectionResult>(
    `/collections/${collectionId}/cancel`,
    withConfirmPassword({ reason }, confirmPassword),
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
    // Raporlar: every live report and the aging drill-through (['report', …]).
    queryClient.invalidateQueries({ queryKey: ['report'] }),
    // Overpayments bank advances; cancellations void them; applications use them.
    queryClient.invalidateQueries({ queryKey: ['customer-advances'] }),
    queryClient.invalidateQueries({ queryKey: ['collection'] }),
  ]);
};

// One collection with its allocations and the reasons (if any) it cannot be
// corrected — financialReads.service.ts's CollectionDetailDto.
export const getCollectionDetail = async (collectionId: string): Promise<CollectionDetail> =>
  (await apiClient.get<CollectionDetail>(`/collections/${collectionId}`)).data;

// §17 correction: cancels the original and posts the replacement in one
// transaction (CANCEL_COLLECTION — PERM).
// The Idempotency-Key also becomes the replacement's own idempotency key.
export const correctCollection = async (
  fileId: string,
  collectionId: string,
  input: PostCollectionRequest & { reason: string },
  idempotencyKey: string,
  confirmPassword?: string,
): Promise<CollectionDto> =>
  (
    await apiClient.post<CollectionDto>(`/files/${fileId}/collections/${collectionId}/correct`, withConfirmPassword(input, confirmPassword), {
      headers: { 'Idempotency-Key': idempotencyKey },
    })
  ).data;
