import {
  documentIdParamSchema,
  registerDocumentSchema,
  requestUploadUrlSchema,
  searchDocumentSchema,
} from '@alacak-takip/shared';
import { Router, type Router as RouterType } from 'express';

import {
  getDownloadUrlHandler,
  registerDocumentHandler,
  requestUploadUrlHandler,
  searchDocumentsHandler,
} from '../handlers/document.handlers.js';
import { authMiddleware } from '../middlewares/auth.middleware.js';
import { idempotencyMiddleware } from '../middlewares/idempotency.middleware.js';
import { globalApiRateLimiter } from '../middlewares/rateLimit.middleware.js';
import { rbacMiddleware } from '../middlewares/rbac.middleware.js';
import { validate } from '../middlewares/validate.middleware.js';

export const documentRouter: RouterType = Router();

// Viewing tier — same as View file/statement (§13.2). The three routes
// below predate this one and have no rbacMiddleware at all (any
// authenticated non-admin can request/register/download); left as-is here
// rather than silently changing already-shipped behavior.
documentRouter.get(
  '/documents',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('VIEW_FILE'),
  validate({ query: searchDocumentSchema }),
  searchDocumentsHandler,
);

documentRouter.post(
  '/documents/upload-url',
  authMiddleware,
  globalApiRateLimiter,
  idempotencyMiddleware,
  validate({ body: requestUploadUrlSchema }),
  requestUploadUrlHandler,
);

documentRouter.post(
  '/documents',
  authMiddleware,
  globalApiRateLimiter,
  idempotencyMiddleware,
  validate({ body: registerDocumentSchema }),
  registerDocumentHandler,
);

documentRouter.get(
  '/documents/:documentId/download-url',
  authMiddleware,
  globalApiRateLimiter,
  validate({ params: documentIdParamSchema }),
  getDownloadUrlHandler,
);
