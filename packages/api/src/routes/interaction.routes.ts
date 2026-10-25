import { createInteractionSchema, draftInteractionSchema, searchInteractionSchema } from '@alacak-takip/shared';
import { Router, type Router as RouterType } from 'express';

import {
  createInteractionHandler,
  draftAvailabilityHandler,
  draftInteractionHandler,
  searchInteractionsHandler,
} from '../handlers/interaction.handlers.js';
import { authMiddleware } from '../middlewares/auth.middleware.js';
import { idempotencyMiddleware } from '../middlewares/idempotency.middleware.js';
import { aiDraftRateLimiter, globalApiRateLimiter, writeRateLimiter } from '../middlewares/rateLimit.middleware.js';
import { rbacMiddleware } from '../middlewares/rbac.middleware.js';
import { validate } from '../middlewares/validate.middleware.js';

export const interactionRouter: RouterType = Router();


interactionRouter.get(
  '/interactions',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('VIEW_FILE'),
  validate({ query: searchInteractionSchema }),
  searchInteractionsHandler,
);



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



interactionRouter.get(
  '/interactions/draft/availability',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('ADD_INTERACTION'),
  draftAvailabilityHandler,
);




interactionRouter.post(
  '/interactions/draft',
  authMiddleware,
  globalApiRateLimiter,
  aiDraftRateLimiter,
  rbacMiddleware('ADD_INTERACTION'),
  validate({ body: draftInteractionSchema }),
  draftInteractionHandler,
);
