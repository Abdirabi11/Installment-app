import { createFileSchema, idParamSchema, searchFileSchema } from '@alacak-takip/shared';
import { Router, type Router as RouterType } from 'express';

import { createFileHandler, getFileHandler, searchFilesHandler } from '../handlers/file.handlers.js';
import { authMiddleware } from '../middlewares/auth.middleware.js';
import { idempotencyMiddleware } from '../middlewares/idempotency.middleware.js';
import { globalApiRateLimiter } from '../middlewares/rateLimit.middleware.js';
import { validate } from '../middlewares/validate.middleware.js';
import { rbacMiddleware } from '../middlewares/rbac.middleware.js';

export const fileRouter: RouterType = Router();

// Re-applied here (after authMiddleware) so it keys by userId — the app-wide
// mount in app.ts runs before auth and can only key by IP.
fileRouter.post(
  '/files',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('CREATE_FILE'),
  idempotencyMiddleware,
  validate({ body: createFileSchema }),
  createFileHandler,
);
fileRouter.get(
  '/files',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('VIEW_FILE'),
  validate({ query: searchFileSchema }),
  searchFilesHandler,
);
fileRouter.get(
  '/files/:id',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('VIEW_FILE'),
  validate({ params: idParamSchema }),
  getFileHandler,
);
