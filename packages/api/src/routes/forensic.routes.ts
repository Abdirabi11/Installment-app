import { findingIdParamSchema } from '@alacak-takip/shared';
import { Router, type Router as RouterType } from 'express';

import { getForensicReportHandler } from '../handlers/forensic.handlers.js';
import { authMiddleware } from '../middlewares/auth.middleware.js';
import { globalApiRateLimiter } from '../middlewares/rateLimit.middleware.js';
import { rbacMiddleware } from '../middlewares/rbac.middleware.js';
import { validate } from '../middlewares/validate.middleware.js';

export const forensicRouter: RouterType = Router();


forensicRouter.get(
  '/reconciliation/findings/:findingId/forensic-report',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('VIEW_FORENSIC_REPORT'),
  validate({ params: findingIdParamSchema }),
  getForensicReportHandler,
);
