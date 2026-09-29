import type { Request, Response } from 'express';

import { UnauthorizedError } from '../security/errors.js';
import { listBranchLookups, listStaffLookups } from '../services/lookup.service.js';

const requireAuth = (req: Request) => {
  if (!req.auth) {
    throw new UnauthorizedError('Authentication required');
  }
  return req.auth;
};

export const listBranchLookupsHandler = async (req: Request, res: Response): Promise<void> => {
  res.status(200).json({ items: await listBranchLookups(requireAuth(req)) });
};

export const listStaffLookupsHandler = async (req: Request, res: Response): Promise<void> => {
  res.status(200).json({ items: await listStaffLookups(requireAuth(req)) });
};
