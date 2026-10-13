import { idParamSchema, staffNotificationListQuerySchema } from '@alacak-takip/shared';
import { Router, type Router as RouterType } from 'express';

import {
  listStaffNotificationsHandler,
  markAllStaffNotificationsReadHandler,
  markStaffNotificationReadHandler,
} from '../handlers/staffNotification.handlers.js';
import { authMiddleware } from '../middlewares/auth.middleware.js';
import { idempotencyMiddleware } from '../middlewares/idempotency.middleware.js';
import { globalApiRateLimiter, writeRateLimiter } from '../middlewares/rateLimit.middleware.js';
import { rbacMiddleware } from '../middlewares/rbac.middleware.js';
import { validate } from '../middlewares/validate.middleware.js';

// §39 the header bell — the caller's own in-app notifications only.
export const staffNotificationRouter: RouterType = Router();

staffNotificationRouter.get(
  '/notifications',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('VIEW_OWN_NOTIFICATIONS'),
  validate({ query: staffNotificationListQuerySchema }),
  listStaffNotificationsHandler,
);

// Registered before /:id/read so "read-all" is never taken for an id.
staffNotificationRouter.post(
  '/notifications/read-all',
  authMiddleware,
  globalApiRateLimiter,
  writeRateLimiter,
  rbacMiddleware('VIEW_OWN_NOTIFICATIONS'),
  idempotencyMiddleware,
  markAllStaffNotificationsReadHandler,
);

staffNotificationRouter.post(
  '/notifications/:id/read',
  authMiddleware,
  globalApiRateLimiter,
  writeRateLimiter,
  rbacMiddleware('VIEW_OWN_NOTIFICATIONS'),
  idempotencyMiddleware,
  validate({ params: idParamSchema }),
  markStaffNotificationReadHandler,
);
