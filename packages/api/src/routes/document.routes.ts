import { documentIdParamSchema, searchDocumentSchema, uploadDocumentQuerySchema } from '@alacak-takip/shared';
import { Router, type Router as RouterType } from 'express';

import {
  getDownloadUrlHandler,
  searchDocumentsHandler,
  uploadDocumentHandler,
} from '../handlers/document.handlers.js';
import { authMiddleware } from '../middlewares/auth.middleware.js';
import { idempotencyMiddleware } from '../middlewares/idempotency.middleware.js';
import { globalApiRateLimiter, writeRateLimiter } from '../middlewares/rateLimit.middleware.js';
import { rbacMiddleware } from '../middlewares/rbac.middleware.js';
import { validate } from '../middlewares/validate.middleware.js';

export const documentRouter: RouterType = Router();




documentRouter.get(
  '/documents',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('VIEW_FILE'),
  validate({ query: searchDocumentSchema }),
  searchDocumentsHandler,
);





documentRouter.post(
  '/documents',
  authMiddleware,
  globalApiRateLimiter,
  writeRateLimiter,
  validate({ query: uploadDocumentQuerySchema }),
  idempotencyMiddleware,
  uploadDocumentHandler,
);

documentRouter.get(
  '/documents/:documentId/download-url',
  authMiddleware,
  globalApiRateLimiter,
  validate({ params: documentIdParamSchema }),
  getDownloadUrlHandler,
);
