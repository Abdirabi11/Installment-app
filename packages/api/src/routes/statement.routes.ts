import { statementExportQuerySchema, statementQuerySchema } from '@alacak-takip/shared';
import { Router, type Router as RouterType } from 'express';

import { exportStatementHandler, getStatementHandler } from '../handlers/statement.handlers.js';
import { authMiddleware } from '../middlewares/auth.middleware.js';
import { globalApiRateLimiter, reportRateLimiter } from '../middlewares/rateLimit.middleware.js';
import { rbacMiddleware } from '../middlewares/rbac.middleware.js';
import { validate } from '../middlewares/validate.middleware.js';

export const statementRouter: RouterType = Router();

statementRouter.get(
  '/statements',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('VIEW_STATEMENT'),
  validate({ query: statementQuerySchema }),
  getStatementHandler,
);

// Ekstre as PDF / Excel (§19, §41.15). Same scope as /statements; throttled
// like a report export (§6.4).
statementRouter.get(
  '/statements/export',
  authMiddleware,
  reportRateLimiter,
  rbacMiddleware('VIEW_STATEMENT'),
  validate({ query: statementExportQuerySchema }),
  exportStatementHandler,
);
