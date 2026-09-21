import type { UpdateTaskInput } from '@alacak-takip/shared';

import { apiClient } from './api-client';
import type { Task, TaskSearchParams, TaskSearchResult } from './task-types';

export const searchTasks = async (params: TaskSearchParams): Promise<TaskSearchResult> => {
  const response = await apiClient.get<TaskSearchResult>('/tasks', { params });
  return response.data;
};

export const updateTask = async (id: string, input: UpdateTaskInput): Promise<Task> => {
  const response = await apiClient.patch<Task>(`/tasks/${id}`, input);
  return response.data;
};
