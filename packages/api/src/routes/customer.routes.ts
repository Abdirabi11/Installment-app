import { createCustomerSchema, idParamSchema, searchCustomerSchema, updateCustomerSchema } from '@alacak-takip/shared';
import { Router, type Router as RouterType } from 'express';

import {
  createCustomerHandler,
  getCustomerHandler,
  searchCustomersHandler,
  updateCustomerHandler,
} from '../handlers/customer.handlers.js';
import { authMiddleware } from '../middlewares/auth.middleware.js';
import { idempotencyMiddleware } from '../middlewares/idempotency.middleware.js';
import { globalApiRateLimiter } from '../middlewares/rateLimit.middleware.js';
import { validate } from '../middlewares/validate.middleware.js';

export const customerRouter: RouterType = Router();

// Re-applied here (after authMiddleware) so it keys by userId — the app-wide
// mount in app.ts runs before auth and can only key by IP.
customerRouter.post(
  '/customers',
  authMiddleware,
  globalApiRateLimiter,
  idempotencyMiddleware,
  validate({ body: createCustomerSchema }),
  createCustomerHandler,
);
customerRouter.get(
  '/customers',
  authMiddleware,
  globalApiRateLimiter,
  validate({ query: searchCustomerSchema }),
  searchCustomersHandler,
);
customerRouter.get(
  '/customers/:id',
  authMiddleware,
  globalApiRateLimiter,
  validate({ params: idParamSchema }),
  getCustomerHandler,
);
customerRouter.patch(
  '/customers/:id',
  authMiddleware,
  globalApiRateLimiter,
  validate({ params: idParamSchema }),
  idempotencyMiddleware,
  validate({ body: updateCustomerSchema }),
  updateCustomerHandler,
);
