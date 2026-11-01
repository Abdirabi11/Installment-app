import {
  adminReasonSchema,
  branchIdParamSchema,
  createBranchSchema,
  updateBranchSchema,
  createUserSchema,
  grantPermissionSchema,
  listUsersQuerySchema,
  financialAuditQuerySchema,
  securityAuditLogQuerySchema,
  updateUserSchema,
  changeUserAccessSchema,
  userIdParamSchema,
  userPermissionParamSchema,
  userSessionParamSchema,
  defaultPermissionsForRole,
  roleSchema,
} from '@alacak-takip/shared';
import { Router, type Request, type Router as RouterType } from 'express';

import {
  createUserHandler,
  deactivateUserHandler,
  getAuditLogsHandler,
  getFinancialAuditHandler,
  listFinancialAuditActorsHandler,
  getUserHandler,
  grantPermissionHandler,
  listSessionsHandler,
  listUsersHandler,
  reactivateUserHandler,
  grantMissingPermissionsHandler,
  revokePermissionHandler,
  terminateAllSessionsHandler,
  terminateSessionHandler,
  updateUserHandler,
  changeUserAccessHandler,
  resetPasswordHandler,
  createBranchHandler,
  deleteBranchHandler,
  listBranchesWithCountsHandler,
  updateBranchHandler,
} from '../handlers/admin.handlers.js';
import { authMiddleware } from '../middlewares/auth.middleware.js';
import { idempotencyMiddleware, idempotent } from '../middlewares/idempotency.middleware.js';
import { globalApiRateLimiter, writeRateLimiter } from '../middlewares/rateLimit.middleware.js';
import { requirePasswordConfirmation } from '../middlewares/confirmPassword.middleware.js';
import { rbacMiddleware } from '../middlewares/rbac.middleware.js';
import { validate } from '../middlewares/validate.middleware.js';

export const adminRouter: RouterType = Router();

// All SYSTEM_ADMIN only (§13.2 "Manage users / settings"). MANAGE_USERS for
// reads, onboarding and session termination; MANAGE_USER_SECURITY for
// permission grants/revokes, role/branch changes and password resets. Writes carry Idempotency-Key (INV-13) and the write rate limit.
// Session listing and termination (remote logout) are TERMINATE_SESSIONS:
// SYSTEM_ADMIN and GENERAL_MANAGER.
const admin = [authMiddleware, globalApiRateLimiter, rbacMiddleware('MANAGE_USERS')];
const adminWrite = [authMiddleware, globalApiRateLimiter, writeRateLimiter, rbacMiddleware('MANAGE_USERS')];
const sessionRead = [authMiddleware, globalApiRateLimiter, rbacMiddleware('TERMINATE_SESSIONS')];
const sessionWrite = [authMiddleware, globalApiRateLimiter, writeRateLimiter, rbacMiddleware('TERMINATE_SESSIONS')];
const adminSecurityWrite = [authMiddleware, globalApiRateLimiter, writeRateLimiter, rbacMiddleware('MANAGE_USER_SECURITY')];

adminRouter.get('/admin/audit-logs', ...admin, validate({ query: securityAuditLogQuerySchema }), getAuditLogsHandler);

// The financial trail (VIEW_FINANCIAL_AUDIT): SYSTEM_ADMIN and GENERAL_MANAGER.
const financialAudit = [authMiddleware, globalApiRateLimiter, rbacMiddleware('VIEW_FINANCIAL_AUDIT')];
adminRouter.get('/admin/financial-audit', ...financialAudit, validate({ query: financialAuditQuerySchema }), getFinancialAuditHandler);
adminRouter.get('/admin/financial-audit/actors', ...financialAudit, listFinancialAuditActorsHandler);

// Şube Yönetimi (MANAGE_BRANCHES: SYSTEM_ADMIN and GENERAL_MANAGER). Writes
// carry Idempotency-Key and a reason; only an empty branch can be deleted.
const branchRead = [authMiddleware, globalApiRateLimiter, rbacMiddleware('MANAGE_BRANCHES')];
const branchWrite = [authMiddleware, globalApiRateLimiter, writeRateLimiter, rbacMiddleware('MANAGE_BRANCHES')];
adminRouter.get('/admin/branches', ...branchRead, listBranchesWithCountsHandler);
adminRouter.post('/admin/branches', ...branchWrite, idempotencyMiddleware, validate({ body: createBranchSchema }), createBranchHandler);
adminRouter.patch(
  '/admin/branches/:branchId',
  ...branchWrite,
  validate({ params: branchIdParamSchema }),
  idempotencyMiddleware,
  validate({ body: updateBranchSchema }),
  updateBranchHandler,
);
adminRouter.delete(
  '/admin/branches/:branchId',
  ...branchWrite,
  validate({ params: branchIdParamSchema }),
  idempotencyMiddleware,
  validate({ body: adminReasonSchema }),
  deleteBranchHandler,
);
adminRouter.get('/admin/users', ...admin, validate({ query: listUsersQuerySchema }), listUsersHandler);
// The response carries the one-time temporary password: cached encrypted.
// Ticking "Bu rolün tüm özel yetkilerini ver" grants permissions: then the
// admin confirms with their own password, like any other grant.
const createsWithGrants = (req: Request): boolean => {
  const body = req.body as { role?: unknown; grantRoleDefaults?: unknown } | undefined;
  const role = roleSchema.safeParse(body?.role);
  return body?.grantRoleDefaults === true && role.success && defaultPermissionsForRole(role.data).length > 0;
};
adminRouter.post(
  '/admin/users',
  ...adminWrite,
  requirePasswordConfirmation('user.create_with_permissions', { when: createsWithGrants }),
  idempotent({ sensitiveResponse: true }),
  validate({ body: createUserSchema }),
  createUserHandler,
);

adminRouter.get('/admin/users/:userId', ...admin, validate({ params: userIdParamSchema }), getUserHandler);
// Correcting a user's name and/or email (MANAGE_USERS): audited with old and new values and the reason.
adminRouter.patch(
  '/admin/users/:userId',
  ...adminWrite,
  validate({ params: userIdParamSchema }),
  idempotencyMiddleware,
  validate({ body: updateUserSchema }),
  updateUserHandler,
);
// Role and/or branch (MANAGE_USER_SECURITY: SYSTEM_ADMIN).
// Ends the user's sessions; refused on one's own account and while the user
// still holds open work the change would strand.
adminRouter.post(
  '/admin/users/:userId/access',
  ...adminSecurityWrite,
  validate({ params: userIdParamSchema }),
  requirePasswordConfirmation('user.role_change'),
  idempotencyMiddleware,
  validate({ body: changeUserAccessSchema }),
  changeUserAccessHandler,
);
// Password reset (MANAGE_USER_SECURITY: SYSTEM_ADMIN).
// The response carries the one-time temporary password: cached encrypted,
// as on create. Never on one's own account; ends every session.
adminRouter.post(
  '/admin/users/:userId/password-reset',
  ...adminSecurityWrite,
  validate({ params: userIdParamSchema }),
  requirePasswordConfirmation('user.password_reset'),
  idempotent({ sensitiveResponse: true }),
  validate({ body: adminReasonSchema }),
  resetPasswordHandler,
);
adminRouter.get('/admin/users/:userId/sessions', ...sessionRead, validate({ params: userIdParamSchema }), listSessionsHandler);
adminRouter.post(
  '/admin/users/:userId/sessions/revoke',
  ...sessionWrite,
  validate({ params: userIdParamSchema }),
  idempotencyMiddleware,
  validate({ body: adminReasonSchema }),
  terminateAllSessionsHandler,
);
adminRouter.post(
  '/admin/users/:userId/sessions/:sessionId/revoke',
  ...sessionWrite,
  validate({ params: userSessionParamSchema }),
  idempotencyMiddleware,
  validate({ body: adminReasonSchema }),
  terminateSessionHandler,
);

adminRouter.post(
  '/admin/users/:userId/permissions',
  ...adminSecurityWrite,
  validate({ params: userIdParamSchema }),
  requirePasswordConfirmation('permission.grant'),
  idempotencyMiddleware,
  validate({ body: grantPermissionSchema }),
  grantPermissionHandler,
);
// "Eksik yetkileri ver" (MANAGE_USER_SECURITY, like a single grant): the
// role's eligible permissions the user lacks, each audited as a grant.
adminRouter.post(
  '/admin/users/:userId/permissions/grant-missing',
  ...adminSecurityWrite,
  validate({ params: userIdParamSchema }),
  requirePasswordConfirmation('permission.grant_missing'),
  idempotencyMiddleware,
  validate({ body: adminReasonSchema }),
  grantMissingPermissionsHandler,
);
adminRouter.post(
  '/admin/users/:userId/permissions/:permission/revoke',
  ...adminSecurityWrite,
  validate({ params: userPermissionParamSchema }),
  requirePasswordConfirmation('permission.revoke'),
  idempotencyMiddleware,
  validate({ body: adminReasonSchema }),
  revokePermissionHandler,
);
// Offboarding: instant, total (sessions revoked, sockets cut, login refused)
// and reversible. MANAGE_USERS: cutting access must be fast in an incident,
// and it grants nothing.
adminRouter.post(
  '/admin/users/:userId/deactivate',
  ...adminWrite,
  validate({ params: userIdParamSchema }),
  requirePasswordConfirmation('user.deactivate'),
  idempotencyMiddleware,
  validate({ body: adminReasonSchema }),
  deactivateUserHandler,
);
adminRouter.post(
  '/admin/users/:userId/reactivate',
  ...adminWrite,
  validate({ params: userIdParamSchema }),
  idempotencyMiddleware,
  validate({ body: adminReasonSchema }),
  reactivateUserHandler,
);
