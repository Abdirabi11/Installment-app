import type { LocalDateInput, TaskPriorityInput, TaskTypeInput, UpdateTaskInput } from '@alacak-takip/shared';

import { apiClient } from './api-client';
import { idempotencyHeaders } from './idempotency';
import type { Task, TaskSearchParams, TaskSearchResult } from './task-types';

export const searchTasks = async (params: TaskSearchParams): Promise<TaskSearchResult> => {
  const response = await apiClient.get<TaskSearchResult>('/tasks', { params });
  return response.data;
};

export const updateTask = async (id: string, input: UpdateTaskInput, idempotencyKey: string): Promise<Task> => {
  const response = await apiClient.patch<Task>(`/tasks/${id}`, input, idempotencyHeaders(idempotencyKey));
  return response.data;
};

export type CreateTaskRequest = {
  customerId: string;
  fileId: string;
  type: TaskTypeInput;
  dueDate: LocalDateInput;
  ownerId: string;
  priority?: TaskPriorityInput;
};

// The owner must be an active staff member who can see the file — checked
// server-side (TASK_OWNER_INVALID).
export const createTask = async (input: CreateTaskRequest, idempotencyKey: string): Promise<Task> =>
  (await apiClient.post<Task>('/tasks', input, idempotencyHeaders(idempotencyKey))).data;
