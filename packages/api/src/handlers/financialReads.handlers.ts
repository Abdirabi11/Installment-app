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



export const getCustomerAdvancesHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const { id } = req.params as unknown as IdParamInput;
  res.status(200).json(await getCustomerAdvances(auth, id));
};


export const getCollectionDetailHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const { collectionId } = req.params as unknown as CollectionIdParamInput;
  res.status(200).json(await getCollectionDetail(auth, collectionId));
};
