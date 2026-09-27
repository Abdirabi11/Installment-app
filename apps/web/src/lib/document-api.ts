import {
  DOCUMENT_MAX_BYTES,
  DOCUMENT_TYPES_BY_EXTENSION,
  documentExtensionOf,
  type DocumentExtension,
  type DocumentTypeInput,
} from '@alacak-takip/shared';

import { apiClient } from './api-client';
import type { CustomerDocument, DocumentSearchParams, DocumentSearchResult } from './document-types';
import { idempotencyHeaders } from './idempotency';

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

// Mirrors the API's own checks so the user hears about an obvious problem
// before waiting for an upload. The API enforces all of them regardless
// (plus the magic-byte check, which only it can do reliably).
export const checkDocumentFile = (file: File): string | null => {
  if (!(documentExtensionOf(file.name) in DOCUMENT_TYPES_BY_EXTENSION)) {
    return 'Yalnızca PDF, JPEG veya PNG dosyaları yüklenebilir.';
  }
  if (file.size === 0) {
    return 'Dosya boş.';
  }
  if (file.size > DOCUMENT_MAX_BYTES) {
    return `Dosya en fazla ${DOCUMENT_MAX_BYTES / (1024 * 1024)} MB olabilir.`;
  }
  return null;
};

const sha256Hex = async (file: File): Promise<string> => {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
};

// §18 — the file streams through the API (never straight to storage): raw
// body, metadata in the query, SHA-256 so the API can prove it received
// exactly these bytes. Content-Type comes from the extension, not
// File.type, which browsers report inconsistently.
export const uploadDocument = async (
  input: { customerId?: string; fileId?: string; type: DocumentTypeInput; file: File },
  idempotencyKey: string,
): Promise<CustomerDocument> => {
  const contentType = DOCUMENT_TYPES_BY_EXTENSION[documentExtensionOf(input.file.name) as DocumentExtension];
  const response = await apiClient.post<CustomerDocument>('/documents', input.file, {
    params: {
      ...(input.customerId ? { customerId: input.customerId } : {}),
      ...(input.fileId ? { fileId: input.fileId } : {}),
      type: input.type,
      fileName: input.file.name,
      sha256: await sha256Hex(input.file),
    },
    headers: { 'Content-Type': contentType, ...idempotencyHeaders(idempotencyKey).headers },
  });
  return response.data;
};
