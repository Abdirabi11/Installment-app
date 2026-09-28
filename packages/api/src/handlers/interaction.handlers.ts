import type { CreateInteractionInput, SearchInteractionInput } from '@alacak-takip/shared';
import type { Request, Response } from 'express';

import { UnauthorizedError } from '../security/errors.js';
import { createInteraction, searchInteractions } from '../services/interaction.service.js';

const requireAuth = (req: Request) => {
  if (!req.auth) {
    throw new UnauthorizedError('Authentication required');
  }
  return req.auth;
};

export const searchInteractionsHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  res.status(200).json(await searchInteractions(auth, req.query as unknown as SearchInteractionInput));
};

export const createInteractionHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  res.status(201).json(await createInteraction(auth, req.body as CreateInteractionInput, new Date()));
};
