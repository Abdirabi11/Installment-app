import { z } from 'zod';

import { DATE_RANGE_ERROR, dateRangeIsOrdered, listFilterFields, paginationSchema } from './common.js';
import { localDateSchema } from './plan.js';

export const taskTypeSchema = z.enum(['OVERDUE_CALL', 'PROMISE_FOLLOWUP', 'DOCUMENT_REQUEST', 'LEGAL_PREP', 'OTHER']);
export type TaskTypeInput = z.infer<typeof taskTypeSchema>;

export const taskPrioritySchema = z.enum(['LOW', 'NORMAL', 'HIGH', 'URGENT']);
export type TaskPriorityInput = z.infer<typeof taskPrioritySchema>;

export const createTaskSchema = z.object({
  customerId: z.string().uuid(),
  fileId: z.string().uuid(),
  type: taskTypeSchema,
  dueDate: localDateSchema,
  ownerId: z.string().uuid(),
  priority: taskPrioritySchema.optional(),
});
export type CreateTaskInput = z.infer<typeof createTaskSchema>;

// OPEN is the creation-only initial status — not a valid manual target, so
// it's deliberately excluded here rather than accepted and rejected later.
export const taskStatusUpdateSchema = z.enum(['IN_PROGRESS', 'DONE', 'CANCELLED']);

export const updateTaskSchema = z
  .object({
    status: taskStatusUpdateSchema.optional(),
    ownerId: z.string().uuid().optional(),
    priority: taskPrioritySchema.optional(),
  })
  .refine((v) => v.status !== undefined || v.ownerId !== undefined || v.priority !== undefined, {
    message: 'At least one of status, ownerId, priority must be provided',
  });
export type UpdateTaskInput = z.infer<typeof updateTaskSchema>;

// Includes OPEN (taskStatusUpdateSchema deliberately excludes it — it's
// creation-only, not a valid manual target) since a search needs to be able
// to ask for exactly the open ones.
export const taskStatusSchema = z.enum(['OPEN', 'IN_PROGRESS', 'DONE', 'CANCELLED']);
export type TaskStatusInput = z.infer<typeof taskStatusSchema>;

// Viewing tier, not ADD_INTERACTION — same reasoning as searchPromiseSchema.
// dateFrom/dateTo: the task's due date (dueDate).
export const searchTaskSchema = paginationSchema
  .extend({
    status: taskStatusSchema.optional(),
    fileId: z.string().uuid().optional(),
    customerId: z.string().uuid().optional(),
    ownerId: z.string().uuid().optional(),
    ...listFilterFields,
  })
  .refine(dateRangeIsOrdered, DATE_RANGE_ERROR);
export type SearchTaskInput = z.infer<typeof searchTaskSchema>;
