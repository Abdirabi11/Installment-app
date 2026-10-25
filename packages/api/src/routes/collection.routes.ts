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


collectionRouter.get(
  '/collections',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('VIEW_FILE'),
  validate({ query: searchCollectionSchema }),
  searchCollectionsHandler,
);



collectionRouter.get(
  '/collections/:collectionId',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('VIEW_FILE'),
  validate({ params: collectionIdParamSchema }),
  getCollectionDetailHandler,
);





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
