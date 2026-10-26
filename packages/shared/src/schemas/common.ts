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

// A calendar day ("2026-10-02") in a query string. Validated strictly: a
// well-formed but impossible date (2026-02-30) is refused, not rolled over.
export const isoDaySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD')
  .refine((s) => {
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
  }, 'Invalid calendar date');

// The filters every main list page shares. branchId only ever narrows:
// the service intersects it with the caller's own scope (§13.1), so a
// branch-scoped user cannot widen their view with it. dateFrom/dateTo are
// whole days, inclusive at both ends.
export const listFilterFields = {
  branchId: z.string().uuid().optional(),
  dateFrom: isoDaySchema.optional(),
  dateTo: isoDaySchema.optional(),
};

export const dateRangeIsOrdered = (q: { dateFrom?: string | undefined; dateTo?: string | undefined }): boolean =>
  !q.dateFrom || !q.dateTo || q.dateFrom <= q.dateTo;
export const DATE_RANGE_ERROR = { message: 'dateFrom must not be after dateTo', path: ['dateFrom'] };
