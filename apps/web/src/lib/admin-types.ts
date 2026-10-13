import type { PermissionInput, RoleInput } from '@alacak-takip/shared';

// Mirrors packages/api/src/services/admin.service.ts's DTOs (dates arrive as
// ISO strings over JSON). No secret — password hash, TOTP secret, recovery
// codes — is ever in these; the one-time temporary password comes only in
// CreateUserResult, once.
export type AdminUserPermission = {
  permission: PermissionInput;
  grantedAt: string;
  expiresAt: string | null;
};

export type AdminUser = {
  id: string;
  email: string;
  fullName: string;
  role: RoleInput;
  branchId: string | null;
  isActive: boolean;
  mustChangePassword: boolean;
  totpEnabled: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  permissions: AdminUserPermission[];
};

export type AdminUserListResult = {
  items: AdminUser[];
  total: number;
  page: number;
  pageSize: number;
};

export type AdminUserListParams = {
  role?: RoleInput;
  isActive?: 'true' | 'false';
  page: number;
  pageSize: number;
};

export type AdminBranch = { id: string; code: string; name: string; isActive: boolean };

export type CreateUserResult = { user: AdminUser; temporaryPassword: string };

// POST /admin/users/:userId/access — the user after the change, how many
// sessions were ended, and the permissions the new role could not keep.
// POST /admin/users/:userId/password-reset — the one-time temporary password,
// as on create: shown once, never stored in the query cache.
export type ResetPasswordResult = { user: AdminUser; temporaryPassword: string; sessionsRevoked: number };

export type ChangeUserAccessResult = { user: AdminUser; sessionsRevoked: number; permissionsRevoked: PermissionInput[] };

export type AdminSession = {
  id: string;
  familyId: string;
  ip: string | null;
  userAgent: string | null;
  createdAt: string;
  expiresAt: string;
  mfaAt: string | null;
  stepUpAt: string | null;
};

// Mirrors packages/api/src/webhooks/webhook.service.ts. `secret` exists only
// on the create response.
export type WebhookSubscription = {
  id: string;
  url: string;
  events: string[];
  isActive: boolean;
  createdAt: string;
};

export type CreateWebhookResult = WebhookSubscription & { secret: string };
