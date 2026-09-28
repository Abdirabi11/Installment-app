import type { CollectionIdParamInput, IdParamInput } from '@alacak-takip/shared';
import type { Request, Response } from 'express';

import { UnauthorizedError } from '../security/errors.js';
import { getCollectionDetail, getCustomerAdvances } from '../services/financialReads.service.js';

const requireAuth = (req: Request) => {
  if (!req.auth) {
    throw new UnauthorizedError('Authentication required');
  }
  return req.auth;
};

// The customer's advance balances and history — what a refund or an
// advance application can draw on (financialReads.service.ts).
export const getCustomerAdvancesHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const { id } = req.params as unknown as IdParamInput;
  res.status(200).json(await getCustomerAdvances(auth, id));
};

// One collection with its allocations and any reason it cannot be corrected.
export const getCollectionDetailHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const { collectionId } = req.params as unknown as CollectionIdParamInput;
  res.status(200).json(await getCollectionDetail(auth, collectionId));
};
