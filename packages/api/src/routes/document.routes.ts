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

// Viewing tier — same as View file/statement (§13.2). Upload and download
// have no rbacMiddleware: any authenticated non-admin may use them, limited
// by §13.1 scope inside the service (SYSTEM_ADMIN is refused there).
documentRouter.get(
  '/documents',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('VIEW_FILE'),
  validate({ query: searchDocumentSchema }),
  searchDocumentsHandler,
);

// §18 — the only upload path: the file streams through the API, so scope,
// the size cap, the type/magic-byte check and hashing all happen before
// anything is stored. Raw body (the file itself, Content-Type = its type);
// metadata in the query. No body parser runs for these content types.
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
