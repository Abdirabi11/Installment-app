import { z } from 'zod';

export const idParamSchema = z.object({
  id: z.string().uuid(),
});
export type IdParamInput = z.infer<typeof idParamSchema>;

export const fileIdParamSchema = z.object({
  fileId: z.string().uuid(),
});
export type FileIdParamInput = z.infer<typeof fileIdParamSchema>;

export const filePlanIdParamSchema = z.object({
  fileId: z.string().uuid(),
  planId: z.string().uuid(),
});
export type FilePlanIdParamInput = z.infer<typeof filePlanIdParamSchema>;

export const fileCollectionIdParamSchema = z.object({
  fileId: z.string().uuid(),
  collectionId: z.string().uuid(),
});
export type FileCollectionIdParamInput = z.infer<typeof fileCollectionIdParamSchema>;

export const collectionIdParamSchema = z.object({
  collectionId: z.string().uuid(),
});
export type CollectionIdParamInput = z.infer<typeof collectionIdParamSchema>;

export const paginationSchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().positive().max(100).default(20),
});
export type PaginationInput = z.infer<typeof paginationSchema>;

// A boolean in a query string: exactly "true" or "false". Never
// z.coerce.boolean() — it is Boolean(value), so the string "false" is true.
export const queryBooleanSchema = z.enum(['true', 'false']).transform((v) => v === 'true');
