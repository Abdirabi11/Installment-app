import type { CreateBranchInput, UpdateBranchInput } from '@alacak-takip/shared';

import { apiClient } from './api-client';
import { idempotencyHeaders } from './idempotency';

// Şube Yönetimi — /admin/branches (MANAGE_BRANCHES: SYSTEM_ADMIN and
// GENERAL_MANAGER, enforced server-side). Every write carries a reason
// (audit note) and an Idempotency-Key.
export type BranchRow = {
  id: string;
  code: string;
  name: string;
  isActive: boolean;
  createdAt: string;
  userCount: number;
  customerCount: number;
  fileCount: number;
};

// The same key the user screens use for this endpoint, so one invalidation
// refreshes every branch list in the admin area.
export const branchKeys = { all: ['admin-branches'] as const };
// The branch filters' lookup (lib/lookup-api.ts) — refreshed after a change too.
export const BRANCH_LOOKUP_KEY = ['lookups', 'branches'] as const;

export const listBranchRows = async (): Promise<BranchRow[]> =>
  (await apiClient.get<{ items: BranchRow[] }>('/admin/branches')).data.items;

export const createBranch = async (input: CreateBranchInput, idempotencyKey: string): Promise<BranchRow> =>
  (await apiClient.post<BranchRow>('/admin/branches', input, idempotencyHeaders(idempotencyKey))).data;

export const updateBranch = async (branchId: string, input: UpdateBranchInput, idempotencyKey: string): Promise<BranchRow> =>
  (await apiClient.patch<BranchRow>(`/admin/branches/${branchId}`, input, idempotencyHeaders(idempotencyKey))).data;

export const deleteBranch = async (branchId: string, reason: string, idempotencyKey: string): Promise<{ deleted: true; id: string }> =>
  (await apiClient.delete<{ deleted: true; id: string }>(`/admin/branches/${branchId}`, { data: { reason }, ...idempotencyHeaders(idempotencyKey) })).data;
