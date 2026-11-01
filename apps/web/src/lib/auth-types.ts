// Mirrors packages/api/src/handlers/auth.handlers.ts's toAuthResponse() DTO
// and the Role enum from the Prisma schema. The backend has no shared
// response-DTO package yet (packages/shared only holds request-side Zod
// schemas), so this is a deliberate, small duplication of the response
// shape rather than a wrong-direction dependency from shared back onto
// backend internals.
import type { PermissionInput } from '@alacak-takip/shared';

export type Role = 'COLLECTION_AGENT' | 'BRANCH_MANAGER' | 'ACCOUNTING' | 'GENERAL_MANAGER' | 'SYSTEM_ADMIN';

export type AuthUser = {
  id: string;
  email: string;
  fullName: string;
  role: Role;
  branchId: string | null;
  // Still on an administrator-issued temporary password: the API refuses
  // everything except POST /auth/password until it is changed.
  mustChangePassword: boolean;
  // Server setting (CONFIRM_PASSWORD_FOR_SENSITIVE_ACTIONS): high-risk
  // actions ask for the current password before they are sent.
  confirmPasswordForSensitiveActions: boolean;
  // The special permissions held right now (granted, not expired) — a UX
  // hint for showing actions; the server authorizes every request again.
  permissions: PermissionInput[];
};

export type AuthSuccessResponse = {
  accessToken: string;
  user: AuthUser;
};
