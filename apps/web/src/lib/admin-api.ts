import type { ChangeUserAccessInput, CreateUserInput, GrantPermissionInput, PermissionInput, UpdateUserInput } from '@alacak-takip/shared';

import type {
  AdminBranch,
  AdminSession,
  AdminUser,
  AdminUserListParams,
  AdminUserListResult,
  ChangeUserAccessResult,
  CreateUserResult,
  ResetPasswordResult,
} from './admin-types';
import { apiClient } from './api-client';
import { idempotencyHeaders } from './idempotency';

// SYSTEM_ADMIN user management (§13, §14). rbacMiddleware is the real
// boundary: MANAGE_USERS for reads, onboarding, sessions and (de)activation;
// MANAGE_USER_SECURITY — the same role plus a fresh TOTP step-up — for
// permission grants/revokes and 2FA resets (callers wrap those in
// withStepUp). Every write carries an Idempotency-Key and a stated reason,
// which lands in the audit row.

export const adminUserKeys = {
  all: ['admin-users'] as const,
  list: (params: AdminUserListParams) => ['admin-users', 'list', params] as const,
  detail: (userId: string) => ['admin-users', 'detail', userId] as const,
  sessions: (userId: string) => ['admin-users', 'sessions', userId] as const,
};

export const listUsers = async (params: AdminUserListParams): Promise<AdminUserListResult> =>
  (await apiClient.get<AdminUserListResult>('/admin/users', { params })).data;

export const getUser = async (userId: string): Promise<AdminUser> => (await apiClient.get<AdminUser>(`/admin/users/${userId}`)).data;

export const listBranches = async (): Promise<AdminBranch[]> =>
  (await apiClient.get<{ items: AdminBranch[] }>('/admin/branches')).data.items;

export const createUser = async (input: CreateUserInput, idempotencyKey: string): Promise<CreateUserResult> =>
  (await apiClient.post<CreateUserResult>('/admin/users', input, idempotencyHeaders(idempotencyKey))).data;

// PATCH /admin/users/:userId — correct a user's name and/or email (MANAGE_USERS, audited).
export const updateUser = async (userId: string, input: UpdateUserInput, idempotencyKey: string): Promise<AdminUser> =>
  (await apiClient.patch<AdminUser>(`/admin/users/${userId}`, input, idempotencyHeaders(idempotencyKey))).data;

// POST /admin/users/:userId/access — role and/or branch (MANAGE_USER_SECURITY:
// callers wrap it in withStepUp). Ends every session of the user.
export const changeUserAccess = async (userId: string, input: ChangeUserAccessInput, idempotencyKey: string): Promise<ChangeUserAccessResult> =>
  (await apiClient.post<ChangeUserAccessResult>(`/admin/users/${userId}/access`, input, idempotencyHeaders(idempotencyKey))).data;

// POST /admin/users/:userId/password-reset (MANAGE_USER_SECURITY: callers wrap
// it in withStepUp). Ends every session; returns the temporary password once.
export const resetPassword = async (userId: string, reason: string, idempotencyKey: string): Promise<ResetPasswordResult> =>
  (await apiClient.post<ResetPasswordResult>(`/admin/users/${userId}/password-reset`, { reason }, idempotencyHeaders(idempotencyKey))).data;

export const listSessions = async (userId: string): Promise<AdminSession[]> =>
  (await apiClient.get<{ items: AdminSession[] }>(`/admin/users/${userId}/sessions`)).data.items;

export const revokeAllSessions = async (userId: string, reason: string, idempotencyKey: string): Promise<{ revoked: number }> =>
  (await apiClient.post<{ revoked: number }>(`/admin/users/${userId}/sessions/revoke`, { reason }, idempotencyHeaders(idempotencyKey))).data;

export const deactivateUser = async (
  userId: string,
  reason: string,
  idempotencyKey: string,
): Promise<{ user: AdminUser; sessionsRevoked: number }> =>
  (
    await apiClient.post<{ user: AdminUser; sessionsRevoked: number }>(
      `/admin/users/${userId}/deactivate`,
      { reason },
      idempotencyHeaders(idempotencyKey),
    )
  ).data;

export const reactivateUser = async (userId: string, reason: string, idempotencyKey: string): Promise<AdminUser> =>
  (await apiClient.post<AdminUser>(`/admin/users/${userId}/reactivate`, { reason }, idempotencyHeaders(idempotencyKey))).data;

// ── Step-up (MANAGE_USER_SECURITY) ─────────────────────────────────────────

export const resetTotp = async (
  userId: string,
  reason: string,
  idempotencyKey: string,
): Promise<{ sessionsRevoked: number; recoveryCodesCleared: number }> =>
  (
    await apiClient.post<{ sessionsRevoked: number; recoveryCodesCleared: number }>(
      `/admin/users/${userId}/totp/reset`,
      { reason },
      idempotencyHeaders(idempotencyKey),
    )
  ).data;

export const grantPermission = async (userId: string, input: GrantPermissionInput, idempotencyKey: string): Promise<AdminUser> =>
  (await apiClient.post<AdminUser>(`/admin/users/${userId}/permissions`, input, idempotencyHeaders(idempotencyKey))).data;

export const revokePermission = async (
  userId: string,
  permission: PermissionInput,
  reason: string,
  idempotencyKey: string,
): Promise<AdminUser> =>
  (await apiClient.post<AdminUser>(`/admin/users/${userId}/permissions/${permission}/revoke`, { reason }, idempotencyHeaders(idempotencyKey)))
    .data;
