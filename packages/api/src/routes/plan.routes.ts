import { activatePlanSchema, createPlanSchema, fileIdParamSchema, filePlanIdParamSchema } from '@alacak-takip/shared';
import { Router, type Router as RouterType } from 'express';

import { activatePlanHandler, createPlanHandler, getActivePlanHandler, listPlanVersionsHandler } from '../handlers/plan.handlers.js';
import { authMiddleware } from '../middlewares/auth.middleware.js';
import { idempotencyMiddleware } from '../middlewares/idempotency.middleware.js';
import { globalApiRateLimiter } from '../middlewares/rateLimit.middleware.js';
import { rbacAnyMiddleware, rbacMiddleware } from '../middlewares/rbac.middleware.js';
import { validate } from '../middlewares/validate.middleware.js';

export const planRouter: RouterType = Router();

// Viewing tier — same as View file (§13.2), not MANAGE_PLAN.
planRouter.get(
  '/files/:fileId/plans/active',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('VIEW_FILE'),
  validate({ params: fileIdParamSchema }),
  getActivePlanHandler,
);

// The file history (plan versions, §24) — viewing tier too.
planRouter.get(
  '/files/:fileId/plans',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('VIEW_FILE'),
  validate({ params: fileIdParamSchema }),
  listPlanVersionsHandler,
);
// A file's first plan is MANAGE_PLAN (branch staff, GM); a plan on a file
// that already had one is REPLACE_PLAN (Muhasebe, GM). Only plan.service
// knows which applies, so the route lets either through and the service
// enforces the exact one.
planRouter.post(
  '/files/:fileId/plans',
  authMiddleware,
  globalApiRateLimiter,
  rbacAnyMiddleware('MANAGE_PLAN', 'REPLACE_PLAN'),
  validate({ params: fileIdParamSchema }),
  idempotencyMiddleware,
  validate({ body: createPlanSchema }),
  createPlanHandler,
);

planRouter.post(
  '/files/:fileId/plans/:planId/activate',
  authMiddleware,
  globalApiRateLimiter,
  rbacAnyMiddleware('MANAGE_PLAN', 'REPLACE_PLAN'),
  validate({ params: filePlanIdParamSchema }),
  idempotencyMiddleware,
  validate({ body: activatePlanSchema }),
  activatePlanHandler,
);
