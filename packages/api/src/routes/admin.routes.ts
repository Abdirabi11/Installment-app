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
} from '@alacak-takip/shared';
import { Router, type Router as RouterType } from 'express';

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
  resetTotpHandler,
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
import { rbacMiddleware } from '../middlewares/rbac.middleware.js';
import { validate } from '../middlewares/validate.middleware.js';

export const adminRouter: RouterType = Router();







const admin = [authMiddleware, globalApiRateLimiter, rbacMiddleware('MANAGE_USERS')];
const adminWrite = [authMiddleware, globalApiRateLimiter, writeRateLimiter, rbacMiddleware('MANAGE_USERS')];
const sessionRead = [authMiddleware, globalApiRateLimiter, rbacMiddleware('TERMINATE_SESSIONS')];
const sessionWrite = [authMiddleware, globalApiRateLimiter, writeRateLimiter, rbacMiddleware('TERMINATE_SESSIONS')];
const adminSecurityWrite = [authMiddleware, globalApiRateLimiter, writeRateLimiter, rbacMiddleware('MANAGE_USER_SECURITY')];

adminRouter.get('/admin/audit-logs', ...admin, validate({ query: securityAuditLogQuerySchema }), getAuditLogsHandler);


const financialAudit = [authMiddleware, globalApiRateLimiter, rbacMiddleware('VIEW_FINANCIAL_AUDIT')];
adminRouter.get('/admin/financial-audit', ...financialAudit, validate({ query: financialAuditQuerySchema }), getFinancialAuditHandler);
adminRouter.get('/admin/financial-audit/actors', ...financialAudit, listFinancialAuditActorsHandler);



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

adminRouter.post('/admin/users', ...adminWrite, idempotent({ sensitiveResponse: true }), validate({ body: createUserSchema }), createUserHandler);

adminRouter.get('/admin/users/:userId', ...admin, validate({ params: userIdParamSchema }), getUserHandler);

adminRouter.patch(
  '/admin/users/:userId',
  ...adminWrite,
  validate({ params: userIdParamSchema }),
  idempotencyMiddleware,
  validate({ body: updateUserSchema }),
  updateUserHandler,
);



adminRouter.post(
  '/admin/users/:userId/access',
  ...adminSecurityWrite,
  validate({ params: userIdParamSchema }),
  idempotencyMiddleware,
  validate({ body: changeUserAccessSchema }),
  changeUserAccessHandler,
);



adminRouter.post(
  '/admin/users/:userId/password-reset',
  ...adminSecurityWrite,
  validate({ params: userIdParamSchema }),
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
  idempotencyMiddleware,
  validate({ body: grantPermissionSchema }),
  grantPermissionHandler,
);
adminRouter.post(
  '/admin/users/:userId/permissions/:permission/revoke',
  ...adminSecurityWrite,
  validate({ params: userPermissionParamSchema }),
  idempotencyMiddleware,
  validate({ body: adminReasonSchema }),
  revokePermissionHandler,
);
adminRouter.post(
  '/admin/users/:userId/totp/reset',
  ...adminSecurityWrite,
  validate({ params: userIdParamSchema }),
  idempotencyMiddleware,
  validate({ body: adminReasonSchema }),
  resetTotpHandler,
);




adminRouter.post(
  '/admin/users/:userId/deactivate',
  ...adminWrite,
  validate({ params: userIdParamSchema }),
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
