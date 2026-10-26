import { z } from 'zod';

import { paginationSchema } from './common.js';

export const documentTypeSchema = z.enum([
  'CONTRACT',
  'TREATMENT_PLAN',
  'INVOICE',
  'ID_CARD',
  'PASSPORT',
  'PROMISSORY_NOTE',
  'PAYMENT_UNDERTAKING',
  'RECEIPT',
  'LEGAL_DOC',
  'OTHER',
]);
export type DocumentTypeInput = z.infer<typeof documentTypeSchema>;

// ══════════ Uploads — §18, §37 ══════════
// Documents are streamed through the API (POST /documents, raw body), never
// uploaded straight to storage, so every limit below is enforced before a
// byte reaches the bucket. Shared with the web client so both sides apply
// the same rules; the API is the one that enforces them.

// 10 MiB — ample for a scanned ID card, contract or receipt as PDF/JPEG/PNG.
export const DOCUMENT_MAX_BYTES = 10 * 1024 * 1024;

// The only accepted file types: extension → MIME type. The API also checks
// the file's own leading bytes ("magic bytes") against this, so a renamed
// file is refused whatever its name or declared Content-Type say.
export const DOCUMENT_TYPES_BY_EXTENSION = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
} as const;
export type DocumentExtension = keyof typeof DOCUMENT_TYPES_BY_EXTENSION;
export type DocumentMimeType = (typeof DOCUMENT_TYPES_BY_EXTENSION)[DocumentExtension];

export const documentExtensionOf = (fileName: string): string => {
  const dot = fileName.lastIndexOf('.');
  return dot > 0 && dot < fileName.length - 1 ? fileName.slice(dot + 1).toLowerCase() : '';
};

// The upload's metadata travels in the query string; the body is the file.
export const uploadDocumentQuerySchema = z
  .object({
    customerId: z.string().uuid().optional(),
    fileId: z.string().uuid().optional(),
    type: documentTypeSchema,
    // Kept as display metadata only (the storage key never uses it). No path
    // separators or control characters — it is shown back to users.
    fileName: z
      .string()
      .trim()
      .min(1)
      .max(255)
      .refine((v) => !/[\\/\u0000-\u001f\u007f]/.test(v), 'fileName must not contain path separators or control characters'),
    // SHA-256 of the exact bytes, computed by the client; the API recomputes
    // it while streaming and refuses a mismatch (corruption or tampering in
    // transit). Being in the URL, it also makes the Idempotency-Key request
    // hash specific to this file's content.
    sha256: z
      .string()
      .regex(/^[a-f0-9]{64}$/i)
      .transform((v) => v.toLowerCase()),
  })
  .refine((v) => v.customerId !== undefined || v.fileId !== undefined, {
    message: 'Either customerId or fileId is required',
    path: ['customerId'],
  });
export type UploadDocumentQueryInput = z.infer<typeof uploadDocumentQuerySchema>;

export const documentIdParamSchema = z.object({
  documentId: z.string().uuid(),
});
export type DocumentIdParamInput = z.infer<typeof documentIdParamSchema>;

export const searchDocumentSchema = paginationSchema
  .extend({
    customerId: z.string().uuid().optional(),
    fileId: z.string().uuid().optional(),
  })
  .refine((v) => v.customerId !== undefined || v.fileId !== undefined, {
    message: 'Either customerId or fileId is required',
    path: ['customerId'],
  });
export type SearchDocumentInput = z.infer<typeof searchDocumentSchema>;
