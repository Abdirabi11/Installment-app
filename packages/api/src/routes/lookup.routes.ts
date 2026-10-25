import { Router, type Router as RouterType } from 'express';

import { listBranchLookupsHandler, listStaffLookupsHandler } from '../handlers/lookup.handlers.js';
import { authMiddleware } from '../middlewares/auth.middleware.js';
import { globalApiRateLimiter } from '../middlewares/rateLimit.middleware.js';
import { rbacMiddleware } from '../middlewares/rbac.middleware.js';

export const lookupRouter: RouterType = Router();



lookupRouter.get('/lookups/branches', authMiddleware, globalApiRateLimiter, rbacMiddleware('VIEW_DASHBOARD'), listBranchLookupsHandler);
lookupRouter.get('/lookups/staff', authMiddleware, globalApiRateLimiter, rbacMiddleware('VIEW_DASHBOARD'), listStaffLookupsHandler);
