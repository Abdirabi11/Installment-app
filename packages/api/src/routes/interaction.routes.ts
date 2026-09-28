import { createInteractionSchema, searchInteractionSchema } from '@alacak-takip/shared';
import { Router, type Router as RouterType } from 'express';

import { createInteractionHandler, searchInteractionsHandler } from '../handlers/interaction.handlers.js';
import { authMiddleware } from '../middlewares/auth.middleware.js';
import { idempotencyMiddleware } from '../middlewares/idempotency.middleware.js';
import { globalApiRateLimiter, writeRateLimiter } from '../middlewares/rateLimit.middleware.js';
import { rbacMiddleware } from '../middlewares/rbac.middleware.js';
import { validate } from '../middlewares/validate.middleware.js';

export const interactionRouter: RouterType = Router();

// Viewing tier — same as View file/statement (§13.2).
interactionRouter.get(
  '/interactions',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('VIEW_FILE'),
  validate({ query: searchInteractionSchema }),
  searchInteractionsHandler,
);

// §13.2 "Add interaction / promise" — ADD_INTERACTION. Idempotent (INV-13):
// a double-tapped "save" logs one call, not two.
interactionRouter.post(
  '/interactions',
  authMiddleware,
  globalApiRateLimiter,
  writeRateLimiter,
  rbacMiddleware('ADD_INTERACTION'),
  idempotencyMiddleware,
  validate({ body: createInteractionSchema }),
  createInteractionHandler,
);
