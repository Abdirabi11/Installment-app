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
  // Approving a change request (§34, §35 — client 2026-11-01). The three
  // above (DUE_DATE_CHANGE, DEBT_REDUCE, DEBT_WRITE_OFF) now mean "may
  // REQUEST" it; nothing moves until a holder of the matching *_APPROVE
  // grant approves.
  'DUE_DATE_CHANGE_APPROVE',
  'DEBT_REDUCE_APPROVE',
  'DEBT_WRITE_OFF_APPROVE',
]);
export type PermissionInput = z.infer<typeof permissionSchema>;

// Which roles a permission can be granted to — the roles of the §13.2
// operation it unlocks. The API enforces this (admin.service.ts →
// rolesEligibleForPermission in rbac.ts); this copy lets the admin screen
// show it up front. rbac.test.ts fails if the two ever disagree.
//
// Change requests (client, 2026-11-01): grants decide, not hard-coded
// roles. Any financial role may be granted the right to REQUEST a vade
// değiştirme / borç azaltma / borç silme (§34 Sistem Yöneticisi: "Yetki").
// APPROVING follows §34: Şube Müdürü "Belirli vade değişikliklerini
// onaylama" (own branch — §13.1 scope), Genel Yönetici "Borç azaltma onayı"
// (and every branch). §34 names no approver for borç silme; it is the
// extreme form of borç azaltma and follows the same GM approval.
const FINANCIAL_ROLES: readonly RoleInput[] = ['COLLECTION_AGENT', 'BRANCH_MANAGER', 'ACCOUNTING', 'GENERAL_MANAGER'];
export const PERMISSION_ELIGIBLE_ROLES: Readonly<Record<PermissionInput, readonly RoleInput[]>> = {
  DEBT_REDUCE: FINANCIAL_ROLES,
  DEBT_WRITE_OFF: FINANCIAL_ROLES,
  COLLECTION_CANCEL: ['ACCOUNTING', 'GENERAL_MANAGER'],
  REFUND_ISSUE: ['ACCOUNTING', 'GENERAL_MANAGER'],
  RESTRUCTURE_APPROVE: ['GENERAL_MANAGER'],
  DUE_DATE_CHANGE: FINANCIAL_ROLES,
  LEGAL_TRANSFER: ['GENERAL_MANAGER'],
  FILE_CLOSE: ['ACCOUNTING', 'GENERAL_MANAGER'],
  DUE_DATE_CHANGE_APPROVE: ['BRANCH_MANAGER', 'GENERAL_MANAGER'],
  DEBT_REDUCE_APPROVE: ['GENERAL_MANAGER'],
  DEBT_WRITE_OFF_APPROVE: ['GENERAL_MANAGER'],
};

// Which roles hold a permission BY DEFAULT — granted on create / role
// change when the admin leaves "Bu rolün tüm özel yetkilerini ver" ticked,
// and flagged "Eksik yetki" on the admin screens while missing. Always a
// subset of PERMISSION_ELIGIBLE_ROLES: eligibility says what an admin MAY
// grant, this what a role normally has. Client decisions: ACCOUNTING and
// GENERAL_MANAGER hold every permission of theirs (2026-10), except that
// ACCOUNTING only requests changes, never approves them; a branch manager
// approves vade changes of its branch; COLLECTION_AGENT holds nothing by
// default — an admin may grant it the request rights (2026-11-01).
export const PERMISSION_DEFAULT_ROLES: Readonly<Record<PermissionInput, readonly RoleInput[]>> = {
  DEBT_REDUCE: ['ACCOUNTING', 'GENERAL_MANAGER'],
  DEBT_WRITE_OFF: ['ACCOUNTING', 'GENERAL_MANAGER'],
  COLLECTION_CANCEL: ['ACCOUNTING', 'GENERAL_MANAGER'],
  REFUND_ISSUE: ['ACCOUNTING', 'GENERAL_MANAGER'],
  RESTRUCTURE_APPROVE: ['GENERAL_MANAGER'],
  DUE_DATE_CHANGE: ['ACCOUNTING', 'GENERAL_MANAGER'],
  LEGAL_TRANSFER: ['GENERAL_MANAGER'],
  FILE_CLOSE: ['ACCOUNTING', 'GENERAL_MANAGER'],
  DUE_DATE_CHANGE_APPROVE: ['BRANCH_MANAGER', 'GENERAL_MANAGER'],
  DEBT_REDUCE_APPROVE: ['GENERAL_MANAGER'],
  DEBT_WRITE_OFF_APPROVE: ['GENERAL_MANAGER'],
};

// Every special permission a role MAY be granted, in the enum's order.
export const permissionsEligibleForRole = (role: RoleInput): PermissionInput[] =>
  permissionSchema.options.filter((permission) => PERMISSION_ELIGIBLE_ROLES[permission].includes(role));

// Every special permission a role holds by default, in the enum's order —
// what "Bu rolün tüm özel yetkilerini ver" grants and "Eksik yetki" counts.
export const defaultPermissionsForRole = (role: RoleInput): PermissionInput[] =>
  permissionSchema.options.filter((permission) => PERMISSION_DEFAULT_ROLES[permission].includes(role));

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
    // true: also grant every special permission the role holds by default
    // (defaultPermissionsForRole), in the same transaction, audited like manual grants. Omitted = false:
    // the API never hands out privileges a caller did not ask for; the admin
    // screen sends true unless the box is unticked.
    grantRoleDefaults: z.boolean().optional(),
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
// changeUserAccessSchema (MANAGE_USER_SECURITY).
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
// SYSTEM_ADMIN). The whole target state is given:
// role, and branchId exactly when the role is branch-scoped (as on create).
export const changeUserAccessSchema = z
  .object({
    role: roleSchema,
    branchId: z.string().uuid().nullable().optional(),
    reason: reasonSchema,
    // As on create: true grants the new role's default permissions it does
    // not already hold, in the same transaction.
    grantRoleDefaults: z.boolean().optional(),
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
