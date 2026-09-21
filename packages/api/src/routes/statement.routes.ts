import { statementQuerySchema } from '@alacak-takip/shared';
import { Router, type Router as RouterType } from 'express';

import { getStatementHandler } from '../handlers/statement.handlers.js';
import { authMiddleware } from '../middlewares/auth.middleware.js';
import { globalApiRateLimiter } from '../middlewares/rateLimit.middleware.js';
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
