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

// Which roles a permission can be granted to — the roles of the §13.2
// operation it unlocks. The API enforces this (admin.service.ts →
// rolesEligibleForPermission in rbac.ts); this copy lets the admin screen
// show it up front. rbac.test.ts fails if the two ever disagree.
export const PERMISSION_ELIGIBLE_ROLES: Readonly<Record<PermissionInput, readonly RoleInput[]>> = {
  DEBT_REDUCE: ['GENERAL_MANAGER'],
  DEBT_WRITE_OFF: ['GENERAL_MANAGER'],
  COLLECTION_CANCEL: ['BRANCH_MANAGER', 'ACCOUNTING', 'GENERAL_MANAGER'],
  REFUND_ISSUE: ['ACCOUNTING', 'GENERAL_MANAGER'],
  RESTRUCTURE_APPROVE: ['GENERAL_MANAGER'],
  DUE_DATE_CHANGE: ['BRANCH_MANAGER', 'GENERAL_MANAGER'],
  LEGAL_TRANSFER: ['GENERAL_MANAGER'],
  FILE_CLOSE: ['BRANCH_MANAGER', 'GENERAL_MANAGER'],
};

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

// PATCH /admin/users/:userId — the administrator corrects a user's name
// and/or sign-in email (MANAGE_USERS). Same rules as createUserSchema; the
// reason goes to the audit row. Role and branch are not here: they change
// what the account may see and do, so they go through
// changeUserAccessSchema, behind a 2FA step-up.
export const updateUserSchema = z
  .object({
    fullName: z.string().trim().min(1).max(200).optional(),
    email: z.string().trim().email().max(254).optional(),
    reason: reasonSchema,
  })
  .strict()
  .refine((v) => v.fullName !== undefined || v.email !== undefined, { message: 'Nothing to update: give fullName and/or email', path: ['fullName'] });
export type UpdateUserInput = z.infer<typeof updateUserSchema>;

// POST /admin/users/:userId/access — role and/or branch (MANAGE_USER_SECURITY:
// SYSTEM_ADMIN with a fresh 2FA step-up). The whole target state is given:
// role, and branchId exactly when the role is branch-scoped (as on create).
export const changeUserAccessSchema = z
  .object({
    role: roleSchema,
    branchId: z.string().uuid().nullable().optional(),
    reason: reasonSchema,
  })
  .strict()
  .superRefine((v, ctx) => {
    if (isBranchScopedRole(v.role) && !v.branchId) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['branchId'], message: `${v.role} requires a branchId` });
    }
    if (!isBranchScopedRole(v.role) && v.branchId) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['branchId'], message: `${v.role} is not branch-scoped; omit branchId` });
    }
  });
export type ChangeUserAccessInput = z.infer<typeof changeUserAccessSchema>;

export const grantPermissionSchema = z.object({
  permission: permissionSchema,
  // Optional expiry for a temporary grant; must be in the future (checked
  // again server-side against the request's own clock).
  expiresAt: z.coerce.date().optional(),
  reason: reasonSchema,
});
export type GrantPermissionInput = z.infer<typeof grantPermissionSchema>;

// ── Şube Yönetimi (MANAGE_BRANCHES: SYSTEM_ADMIN, GENERAL_MANAGER) ──
// code: the short unique branch code (e.g. AVC), stored upper-case.
const branchCodeSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9-]{2,20}$/, 'Branch code: 2–20 letters (A–Z), digits or dashes')
  .transform((s) => s.toUpperCase());
const branchNameSchema = z.string().trim().min(2).max(100);

export const branchIdParamSchema = z.object({ branchId: z.string().uuid() });
export type BranchIdParamInput = z.infer<typeof branchIdParamSchema>;

export const createBranchSchema = z.object({ code: branchCodeSchema, name: branchNameSchema, reason: reasonSchema }).strict();
export type CreateBranchInput = z.infer<typeof createBranchSchema>;

export const updateBranchSchema = z
  .object({ code: branchCodeSchema.optional(), name: branchNameSchema.optional(), reason: reasonSchema })
  .strict()
  .refine((v) => v.code !== undefined || v.name !== undefined, { message: 'Nothing to update: give code and/or name', path: ['name'] });
export type UpdateBranchInput = z.infer<typeof updateBranchSchema>;

// DELETE takes only the reason (adminReasonSchema).
