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

export const requestUploadUrlSchema = z
  .object({
    customerId: z.string().uuid().optional(),
    fileId: z.string().uuid().optional(),
    type: documentTypeSchema,
    fileName: z.string().min(1).max(255),
    mimeType: z.string().min(1).max(255),
  })
  .refine((v) => v.customerId !== undefined || v.fileId !== undefined, {
    message: 'Either customerId or fileId is required',
    path: ['customerId'],
  });
export type RequestUploadUrlInput = z.infer<typeof requestUploadUrlSchema>;

export const registerDocumentSchema = z
  .object({
    id: z.string().uuid(),
    storageKey: z.string().min(1),
    customerId: z.string().uuid().optional(),
    fileId: z.string().uuid().optional(),
    type: documentTypeSchema,
    fileName: z.string().min(1).max(255),
    sizeBytes: z.coerce.number().int().positive(),
    mimeType: z.string().min(1).max(255),
    sha256: z
      .string()
      .regex(/^[a-f0-9]{64}$/i)
      .transform((v) => v.toLowerCase()),
  })
  .refine((v) => v.customerId !== undefined || v.fileId !== undefined, {
    message: 'Either customerId or fileId is required',
    path: ['customerId'],
  });
export type RegisterDocumentInput = z.infer<typeof registerDocumentSchema>;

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
