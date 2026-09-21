import { apiClient } from './api-client';
import type { DocumentSearchParams, DocumentSearchResult } from './document-types';

export const searchDocuments = async (params: DocumentSearchParams): Promise<DocumentSearchResult> => {
  const response = await apiClient.get<DocumentSearchResult>('/documents', { params });
  return response.data;
};

export const getDocumentDownloadUrl = async (documentId: string): Promise<{ downloadUrl: string; expiresInSeconds: number }> => {
  const response = await apiClient.get<{ downloadUrl: string; expiresInSeconds: number }>(
    `/documents/${documentId}/download-url`,
  );
  return response.data;
};
