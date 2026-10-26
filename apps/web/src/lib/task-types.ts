import type { TaskPriorityInput, TaskStatusInput, TaskTypeInput } from '@alacak-takip/shared';
import type { ListFilterParams } from './list-filters';

// Mirrors packages/api/src/services/task.service.ts's TaskDto.
export type Task = {
  id: string;
  customerId: string;
  fileId: string;
  type: TaskTypeInput;
  dueDate: string;
  ownerId: string;
  priority: TaskPriorityInput;
  status: TaskStatusInput;
  autoCreated: boolean;
  closedAt: string | null;
};

export type TaskSearchResult = { items: Task[]; total: number; page: number; pageSize: number };

export type TaskSearchParams = ListFilterParams & {
  status?: TaskStatusInput;
  fileId?: string;
  customerId?: string;
  ownerId?: string;
  page?: number;
  pageSize?: number;
};
