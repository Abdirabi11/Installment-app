import { z } from 'zod';

import { paginationSchema } from './common.js';

// Mirrors the Prisma Role / Permission enums (packages/api/prisma/schema.prisma).
export const roleSchema = z.enum(['COLLECTION_AGENT', 'BRANCH_MANAGER', 'ACCOUNTING', 'GENERAL_MANAGER', 'SYSTEM_ADMIN']);
export type RoleInput = z.infer<typeof roleSchema>;

export const permissionSchema = z.enum([
  'DEBT_REDUCE',
  'DEBT_WRITE_OFF',
  'COLLECTION_CANCEL',
  'REFUND_ISSUE',
  'RESTRUCTURE_APPROVE',
  'DUE_DATE_CHANGE',
  'LEGAL_TRANSFER',
  'FILE_CLOSE',
]);
export type PermissionInput = z.infer<typeof permissionSchema>;

// §13.1: agents and branch managers are scoped to a branch and cannot work
// without one; ACCOUNTING / GENERAL_MANAGER / SYSTEM_ADMIN are not
// branch-scoped, and a branchId on them would only mislead.
const BRANCH_SCOPED_ROLES: readonly RoleInput[] = ['COLLECTION_AGENT', 'BRANCH_MANAGER'];
export const isBranchScopedRole = (role: RoleInput): boolean => BRANCH_SCOPED_ROLES.includes(role);

export const createUserSchema = z
  .object({
    email: z.string().trim().email().max(254),
    fullName: z.string().trim().min(1).max(200),
    role: roleSchema,
    branchId: z.string().uuid().nullable().optional(),
  })
  .superRefine((v, ctx) => {
    if (isBranchScopedRole(v.role) && !v.branchId) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['branchId'], message: `${v.role} requires a branchId` });
    }
    if (!isBranchScopedRole(v.role) && v.branchId) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['branchId'], message: `${v.role} is not branch-scoped; omit branchId` });
    }
  });
export type CreateUserInput = z.infer<typeof createUserSchema>;

export const listUsersQuerySchema = paginationSchema.extend({
  role: roleSchema.optional(),
  branchId: z.string().uuid().optional(),
  isActive: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
});
export type ListUsersQueryInput = z.infer<typeof listUsersQuerySchema>;

export const userIdParamSchema = z.object({ userId: z.string().uuid() });
export type UserIdParamInput = z.infer<typeof userIdParamSchema>;

export const userSessionParamSchema = z.object({ userId: z.string().uuid(), sessionId: z.string().uuid() });
export type UserSessionParamInput = z.infer<typeof userSessionParamSchema>;

export const userPermissionParamSchema = z.object({ userId: z.string().uuid(), permission: permissionSchema });
export type UserPermissionParamInput = z.infer<typeof userPermissionParamSchema>;

// Every security-relevant admin action states why — it lands in the audit
// row's note (§14), so "who removed this manager's cancel right, and why"
// is answerable from the log alone.
const reasonSchema = z.string().trim().min(3).max(500);

export const adminReasonSchema = z.object({ reason: reasonSchema });
export type AdminReasonInput = z.infer<typeof adminReasonSchema>;

export const grantPermissionSchema = z.object({
  permission: permissionSchema,
  // Optional expiry for a temporary grant; must be in the future (checked
  // again server-side against the request's own clock).
  expiresAt: z.coerce.date().optional(),
  reason: reasonSchema,
});
export type GrantPermissionInput = z.infer<typeof grantPermissionSchema>;
