import { apiClient } from './api-client';
import type { PromiseSearchParams, PromiseSearchResult } from './promise-types';

export const searchPromises = async (params: PromiseSearchParams): Promise<PromiseSearchResult> => {
  const response = await apiClient.get<PromiseSearchResult>('/promises', { params });
  return response.data;
};
