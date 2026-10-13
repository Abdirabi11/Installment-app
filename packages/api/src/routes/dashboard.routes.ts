import { dashboardFilterSchema, executiveSummaryQuerySchema, frontDeskListQuerySchema } from '@alacak-takip/shared';
import { Router, type Router as RouterType } from 'express';

import {
  getDashboardHandler,
  getExecutiveSummaryHandler,
  getFrontDeskCollectedHandler,
  getFrontDeskExpectedHandler,
  getFrontDeskMissedHandler,
} from '../handlers/dashboard.handlers.js';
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

// Owner / general-manager summary: every branch for GENERAL_MANAGER and
// ACCOUNTING, their own branch only for BRANCH_MANAGER (executive.service.ts, §13.1).
dashboardRouter.get(
  '/dashboard/executive',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('VIEW_DASHBOARD'),
  validate({ query: executiveSummaryQuerySchema }),
  getExecutiveSummaryHandler,
);

// Banko Ekranı — the three front-desk lists. Same tier as the dashboard;
// what each caller sees is their §13.1 scope (an agent: their own files).
const frontDeskRoutes = [
  ['/dashboard/front-desk/expected', getFrontDeskExpectedHandler],
  ['/dashboard/front-desk/collected', getFrontDeskCollectedHandler],
  ['/dashboard/front-desk/missed', getFrontDeskMissedHandler],
] as const;
for (const [path, handler] of frontDeskRoutes) {
  dashboardRouter.get(path, authMiddleware, globalApiRateLimiter, rbacMiddleware('VIEW_DASHBOARD'), validate({ query: frontDeskListQuerySchema }), handler);
}
