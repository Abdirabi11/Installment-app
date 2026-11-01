import { createPromiseSchema, idParamSchema, searchPromiseSchema, updatePromiseSchema } from '@alacak-takip/shared';
import { Router, type Router as RouterType } from 'express';

import { createPromiseHandler, promiseHistoryHandler, searchPromisesHandler, updatePromiseHandler } from '../handlers/promise.handlers.js';
import { authMiddleware } from '../middlewares/auth.middleware.js';
import { idempotencyMiddleware } from '../middlewares/idempotency.middleware.js';
import { globalApiRateLimiter } from '../middlewares/rateLimit.middleware.js';
import { rbacMiddleware } from '../middlewares/rbac.middleware.js';
import { validate } from '../middlewares/validate.middleware.js';

export const promiseRouter: RouterType = Router();

// Viewing tier — same as View file/statement (§13.2), not ADD_INTERACTION.
promiseRouter.get(
  '/promises',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('VIEW_FILE'),
  validate({ query: searchPromiseSchema }),
  searchPromisesHandler,
);

// §13.2 "Add interaction / promise" tier — ADD_INTERACTION.
promiseRouter.post(
  '/promises',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('ADD_INTERACTION'),
  idempotencyMiddleware,
  validate({ body: createPromiseSchema }),
  createPromiseHandler,
);

// İptal or edit (§23): ADD_INTERACTION, the tier that may take a promise
// (§34 "Tahsilat Personeli: Ödeme sözü alma"). Scope and the edit rules are
// enforced in promise.service. No password: operational, not a debt change.
promiseRouter.patch(
  '/promises/:id',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('ADD_INTERACTION'),
  validate({ params: idParamSchema }),
  idempotencyMiddleware,
  validate({ body: updatePromiseSchema }),
  updatePromiseHandler,
);

// §36 history of one promise (edits and its cancellation) — viewing tier.
promiseRouter.get(
  '/promises/:id/history',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('VIEW_FILE'),
  validate({ params: idParamSchema }),
  promiseHistoryHandler,
);
