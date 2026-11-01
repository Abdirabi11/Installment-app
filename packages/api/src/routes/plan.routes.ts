import { activatePlanSchema, createPlanSchema, fileIdParamSchema, filePlanIdParamSchema } from '@alacak-takip/shared';
import { Router, type Router as RouterType } from 'express';

import { activatePlanHandler, createPlanHandler, getActivePlanHandler, listPlanVersionsHandler } from '../handlers/plan.handlers.js';
import { authMiddleware } from '../middlewares/auth.middleware.js';
import { idempotencyMiddleware } from '../middlewares/idempotency.middleware.js';
import { globalApiRateLimiter } from '../middlewares/rateLimit.middleware.js';
import { rbacMiddleware } from '../middlewares/rbac.middleware.js';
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
planRouter.post(
  '/files/:fileId/plans',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('MANAGE_PLAN'),
  validate({ params: fileIdParamSchema }),
  idempotencyMiddleware,
  validate({ body: createPlanSchema }),
  createPlanHandler,
);

planRouter.post(
  '/files/:fileId/plans/:planId/activate',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('MANAGE_PLAN'),
  validate({ params: filePlanIdParamSchema }),
  idempotencyMiddleware,
  validate({ body: activatePlanSchema }),
  activatePlanHandler,
);
