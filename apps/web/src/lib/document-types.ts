import type { DocumentTypeInput } from '@alacak-takip/shared';

// Mirrors packages/api/src/services/document.service.ts's DocumentDto —
// deliberately has no storageKey/URL field; a download always goes through
// GET /documents/:documentId/download-url (§18's short-lived signed URLs).
export type CustomerDocument = {
  id: string;
  fileId: string | null;
  customerId: string | null;
  type: DocumentTypeInput;
  fileName: string;
  sizeBytes: number;
  mimeType: string;
  sha256: string;
  uploadedById: string;
  uploadedAt: string;
};

export type DocumentSearchResult = {
  items: CustomerDocument[];
  total: number;
  page: number;
  pageSize: number;
};

export type DocumentSearchParams = {
  customerId?: string;
  fileId?: string;
  page?: number;
  pageSize?: number;
};
