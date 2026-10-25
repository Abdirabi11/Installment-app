import type { QueryClient } from '@tanstack/react-query';

import { apiClient } from './api-client';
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




export const invalidateAfterCollectionChange = async (queryClient: QueryClient, fileId: string): Promise<void> => {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ['plan', fileId] }),
    queryClient.invalidateQueries({ queryKey: ['file', fileId] }),
    queryClient.invalidateQueries({ predicate: (q) => q.queryKey[0] === 'statement' && q.queryKey.includes(fileId) }),
    queryClient.invalidateQueries({ queryKey: ['collections'] }),
    queryClient.invalidateQueries({ queryKey: ['files'] }),
    queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
    
    queryClient.invalidateQueries({ queryKey: ['report'] }),
    
    queryClient.invalidateQueries({ queryKey: ['customer-advances'] }),
    queryClient.invalidateQueries({ queryKey: ['collection'] }),
  ]);
};



export const getCollectionDetail = async (collectionId: string): Promise<CollectionDetail> =>
  (await apiClient.get<CollectionDetail>(`/collections/${collectionId}`)).data;




export const correctCollection = async (
  fileId: string,
  collectionId: string,
  input: PostCollectionRequest & { reason: string },
  idempotencyKey: string,
): Promise<CollectionDto> =>
  (
    await apiClient.post<CollectionDto>(`/files/${fileId}/collections/${collectionId}/correct`, input, {
      headers: { 'Idempotency-Key': idempotencyKey },
    })
  ).data;
