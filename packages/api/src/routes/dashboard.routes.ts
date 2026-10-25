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



dashboardRouter.get(
  '/dashboard/executive',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('VIEW_DASHBOARD'),
  validate({ query: executiveSummaryQuerySchema }),
  getExecutiveSummaryHandler,
);



const frontDeskRoutes = [
  ['/dashboard/front-desk/expected', getFrontDeskExpectedHandler],
  ['/dashboard/front-desk/collected', getFrontDeskCollectedHandler],
  ['/dashboard/front-desk/missed', getFrontDeskMissedHandler],
] as const;
for (const [path, handler] of frontDeskRoutes) {
  dashboardRouter.get(path, authMiddleware, globalApiRateLimiter, rbacMiddleware('VIEW_DASHBOARD'), validate({ query: frontDeskListQuerySchema }), handler);
}
