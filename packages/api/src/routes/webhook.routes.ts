import { adminReasonSchema, createWebhookSubscriptionSchema, webhookIdParamSchema } from '@alacak-takip/shared';
import { Router, type Router as RouterType } from 'express';

import { createWebhookHandler, disableWebhookHandler, listWebhooksHandler } from '../handlers/webhook.handlers.js';
import { authMiddleware } from '../middlewares/auth.middleware.js';
import { idempotencyMiddleware, idempotent } from '../middlewares/idempotency.middleware.js';
import { globalApiRateLimiter, writeRateLimiter } from '../middlewares/rateLimit.middleware.js';
import { rbacMiddleware } from '../middlewares/rbac.middleware.js';
import { validate } from '../middlewares/validate.middleware.js';

export const webhookRouter: RouterType = Router();

// §19 outbound webhook subscriptions — SYSTEM_ADMIN only. Creating needs a
// fresh step-up (CREATE_WEBHOOK); listing and disabling do not
// (MANAGE_WEBHOOKS). Writes carry Idempotency-Key (INV-13).
webhookRouter.get('/admin/webhooks', authMiddleware, globalApiRateLimiter, rbacMiddleware('MANAGE_WEBHOOKS'), listWebhooksHandler);

// The response carries the one-time signing secret: cached encrypted.
webhookRouter.post(
  '/admin/webhooks',
  authMiddleware,
  globalApiRateLimiter,
  writeRateLimiter,
  rbacMiddleware('CREATE_WEBHOOK'),
  idempotent({ sensitiveResponse: true }),
  validate({ body: createWebhookSubscriptionSchema }),
  createWebhookHandler,
);

webhookRouter.post(
  '/admin/webhooks/:webhookId/disable',
  authMiddleware,
  globalApiRateLimiter,
  writeRateLimiter,
  rbacMiddleware('MANAGE_WEBHOOKS'),
  validate({ params: webhookIdParamSchema }),
  idempotencyMiddleware,
  validate({ body: adminReasonSchema }),
  disableWebhookHandler,
);
