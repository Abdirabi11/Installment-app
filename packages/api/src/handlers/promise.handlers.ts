import type { CreatePromiseInput, IdParamInput, SearchPromiseInput, UpdatePromiseInput } from '@alacak-takip/shared';
import type { Request, Response } from 'express';

import { getTraceContext } from '../middlewares/traceContext.js';
import { UnauthorizedError } from '../security/errors.js';
import { cancelPromise, createPromise, editPromise, getPromiseHistory, searchPromises } from '../services/promise.service.js';

const requireAuth = (req: Request) => {
  if (!req.auth) {
    throw new UnauthorizedError('Authentication required');
  }
  return req.auth;
};

export const createPromiseHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const input = req.body as CreatePromiseInput;
  const promise = await createPromise(auth, input, getTraceContext(), { ip: req.ip ?? null, userAgent: req.header('user-agent') ?? null });
  res.status(201).json(promise);
};

export const updatePromiseHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const { id } = req.params as unknown as IdParamInput;
  const input = req.body as UpdatePromiseInput;
  const meta = { ip: req.ip ?? null, userAgent: req.header('user-agent') ?? null };
  // Two bodies (shared updatePromiseSchema): the manual İptal, or an edit (§23).
  const promise =
    'status' in input
      ? await cancelPromise(auth, id, input, getTraceContext(), meta, new Date())
      : await editPromise(auth, id, input, getTraceContext(), meta, new Date());
  res.status(200).json(promise);
};

export const searchPromisesHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const query = req.query as unknown as SearchPromiseInput;
  const result = await searchPromises(auth, query);
  res.status(200).json(result);
};

export const promiseHistoryHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const { id } = req.params as unknown as IdParamInput;
  res.status(200).json({ items: await getPromiseHistory(auth, id) });
};
