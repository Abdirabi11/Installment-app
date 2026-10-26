import type {
  CancelCollectionInput,
  CollectionIdParamInput,
  CorrectCollectionInput,
  FileCollectionIdParamInput,
  FileIdParamInput,
  PostCollectionInput,
  SearchCollectionInput,
} from '@alacak-takip/shared';
import type { Request, Response } from 'express';

import { getTraceContext } from '../middlewares/traceContext.js';
import { DomainError, UnauthorizedError } from '../security/errors.js';
import { cancelCollection, correctCollection, postCollection, searchCollections } from '../services/collection.service.js';

const requireAuth = (req: Request) => {
  if (!req.auth) {
    throw new UnauthorizedError('Authentication required');
  }
  return req.auth;
};

const requestMeta = (req: Request) => ({
  ip: req.ip ?? null,
  userAgent: req.header('user-agent') ?? null,
});

const requireIdempotencyKey = (req: Request): string => {
  const key = req.header('idempotency-key');
  if (!key) {
    // Belt and suspenders — idempotencyMiddleware already enforces this
    // upstream, but the handler must not proceed without it either.
    throw new DomainError('IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header is required');
  }
  return key;
};

export const searchCollectionsHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const query = req.query as unknown as SearchCollectionInput;
  const result = await searchCollections(auth, query);
  res.status(200).json(result);
};

export const postCollectionHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const { fileId } = req.params as unknown as FileIdParamInput;
  const input = req.body as PostCollectionInput;
  const idempotencyKey = requireIdempotencyKey(req);
  // "Today" computed once per request and threaded down — §4.2.
  const collection = await postCollection(auth, fileId, input, idempotencyKey, getTraceContext(), requestMeta(req), new Date());
  res.status(201).json(collection);
};

export const cancelCollectionHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const { collectionId } = req.params as unknown as CollectionIdParamInput;
  const { reason } = req.body as CancelCollectionInput;
  const result = await cancelCollection(auth, collectionId, reason, getTraceContext(), requestMeta(req), new Date());
  res.status(200).json(result);
};

export const correctCollectionHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const { fileId, collectionId } = req.params as unknown as FileCollectionIdParamInput;
  const { reason, ...postInput } = req.body as CorrectCollectionInput;
  const idempotencyKey = requireIdempotencyKey(req);
  const collection = await correctCollection(
    auth,
    fileId,
    collectionId,
    reason,
    postInput,
    idempotencyKey,
    getTraceContext(),
    requestMeta(req),
    new Date(),
  );
  res.status(201).json(collection);
};
