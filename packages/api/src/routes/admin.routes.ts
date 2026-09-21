import { securityAuditLogQuerySchema } from '@alacak-takip/shared';
import { Router, type Router as RouterType } from 'express';

import { getAuditLogsHandler } from '../handlers/admin.handlers.js';
import { authMiddleware } from '../middlewares/auth.middleware.js';
import { globalApiRateLimiter } from '../middlewares/rateLimit.middleware.js';
import { rbacMiddleware } from '../middlewares/rbac.middleware.js';
import { validate } from '../middlewares/validate.middleware.js';

export const adminRouter: RouterType = Router();

// §14.1 — highly restricted: SYSTEM_ADMIN only, via the same MANAGE_USERS
// operation that gates user/role/settings management (§13.2's "Manage
// users / settings" row).
adminRouter.get(
  '/admin/audit-logs',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('MANAGE_USERS'),
  validate({ query: securityAuditLogQuerySchema }),
  getAuditLogsHandler,
);
