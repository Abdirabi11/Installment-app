import { dashboardFilterSchema, executiveDailyCollectionsQuerySchema, executiveSummaryQuerySchema } from '@alacak-takip/shared';
import { Router, type Router as RouterType } from 'express';

import { getDashboardHandler, getExecutiveDailyCollectionsHandler, getExecutiveSummaryHandler } from '../handlers/dashboard.handlers.js';
import { authMiddleware } from '../middlewares/auth.middleware.js';
import { globalApiRateLimiter } from '../middlewares/rateLimit.middleware.js';
import { rbacMiddleware } from '../middlewares/rbac.middleware.js';
import { validate } from '../middlewares/validate.middleware.js';

export const dashboardRouter: RouterType = Router();

dashboardRouter.get(
  '/dashboard',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('VIEW_DASHBOARD'),
  validate({ query: dashboardFilterSchema }),
  getDashboardHandler,
);

// Owner / general-manager summary: every branch, so GENERAL_MANAGER and
// ACCOUNTING only (enforced in executive.service.ts, §13.1).
dashboardRouter.get(
  '/dashboard/executive',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('VIEW_DASHBOARD'),
  validate({ query: executiveSummaryQuerySchema }),
  getExecutiveSummaryHandler,
);

// Day-by-day drill-down of one month of the collections trend; same roles.
dashboardRouter.get(
  '/dashboard/executive/collections-daily',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('VIEW_DASHBOARD'),
  validate({ query: executiveDailyCollectionsQuerySchema }),
  getExecutiveDailyCollectionsHandler,
);
