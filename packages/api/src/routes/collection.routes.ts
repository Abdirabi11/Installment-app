import {
  cancelCollectionSchema,
  collectionIdParamSchema,
  correctCollectionSchema,
  fileCollectionIdParamSchema,
  fileIdParamSchema,
  idempotencyKeyHeaderSchema,
  postCollectionSchema,
  searchCollectionSchema,
} from '@alacak-takip/shared';
import { Router, type Router as RouterType } from 'express';

import {
  cancelCollectionHandler,
  correctCollectionHandler,
  postCollectionHandler,
  searchCollectionsHandler,
} from '../handlers/collection.handlers.js';
import { getCollectionDetailHandler } from '../handlers/financialReads.handlers.js';
import { authMiddleware } from '../middlewares/auth.middleware.js';
import { idempotencyMiddleware } from '../middlewares/idempotency.middleware.js';
import { globalApiRateLimiter } from '../middlewares/rateLimit.middleware.js';
import { rbacMiddleware } from '../middlewares/rbac.middleware.js';
import { validate } from '../middlewares/validate.middleware.js';

export const collectionRouter: RouterType = Router();

// Viewing tier — same as View file/statement (§13.2).
collectionRouter.get(
  '/collections',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('VIEW_FILE'),
  validate({ query: searchCollectionSchema }),
  searchCollectionsHandler,
);

// One collection with its allocations and correction blockers — for the
// correction screen (financialReads.service.ts). Same viewing tier/scope.
collectionRouter.get(
  '/collections/:collectionId',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('VIEW_FILE'),
  validate({ params: collectionIdParamSchema }),
  getCollectionDetailHandler,
);

// Header/params validated first. The idempotency check runs on the RAW
// body — it must sit before body validation, since Zod transforms the
// minor-units string to bigint, which JSON.stringify (used for the request
// hash) cannot serialise.
collectionRouter.post(
  '/files/:fileId/collections',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('POST_COLLECTION'),
  validate({ headers: idempotencyKeyHeaderSchema, params: fileIdParamSchema }),
  idempotencyMiddleware,
  validate({ body: postCollectionSchema }),
  postCollectionHandler,
);

// Cancellation is PERM+2FA (COLLECTION_CANCEL) — §13.2. No Idempotency-Key:
// re-cancelling an already-cancelled collection is rejected by the service
// itself (COLLECTION_ALREADY_CANCELLED), which is idempotent in effect —
// but the header is still required, matching every other mutation (INV-13).
collectionRouter.post(
  '/collections/:collectionId/cancel',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('CANCEL_COLLECTION'),
  validate({ headers: idempotencyKeyHeaderSchema, params: collectionIdParamSchema }),
  idempotencyMiddleware,
  validate({ body: cancelCollectionSchema }),
  cancelCollectionHandler,
);

// Correction (cancel + post-new, linked by replacesId) carries the same
// PERM+2FA gate as cancellation, since it performs one.
collectionRouter.post(
  '/files/:fileId/collections/:collectionId/correct',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('CANCEL_COLLECTION'),
  validate({ headers: idempotencyKeyHeaderSchema, params: fileCollectionIdParamSchema }),
  idempotencyMiddleware,
  validate({ body: correctCollectionSchema }),
  correctCollectionHandler,
);
