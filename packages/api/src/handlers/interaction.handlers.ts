import type { CreateInteractionInput, DraftInteractionInput, SearchInteractionInput } from '@alacak-takip/shared';
import type { Request, Response } from 'express';

import { createClaudeInteractionExtractor, type InteractionExtractor } from '../ai/interactionExtractor.js';
import { env } from '../config/env.js';
import { UnauthorizedError } from '../security/errors.js';
import { createInteraction, searchInteractions } from '../services/interaction.service.js';
import { draftInteraction } from '../services/interactionDraft.service.js';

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
  res.status(201).json(await createInteraction(auth, req.body as CreateInteractionInput, new Date(), { ip: req.ip ?? null, userAgent: req.header('user-agent') ?? null }));
};

// null while AI_ASSIST_ENABLED=false (KVKK gate, Q9): the route answers 503
// AI_ASSIST_DISABLED and the web app hides the button.
let extractor: InteractionExtractor | null =
  env.AI_ASSIST_ENABLED && env.ANTHROPIC_API_KEY
    ? createClaudeInteractionExtractor({ apiKey: env.ANTHROPIC_API_KEY, model: env.AI_ASSIST_MODEL, timeoutMs: env.AI_ASSIST_TIMEOUT_MS })
    : null;

// Test seam: integration tests swap in a stub so no suite calls a real model.
export const setInteractionExtractorForTests = (next: InteractionExtractor | null): void => {
  extractor = next;
};

// Lets the web app decide whether to render "AI ile Doldur" at all, instead
// of discovering AI_ASSIST_DISABLED on the first click.
export const draftAvailabilityHandler = (_req: Request, res: Response): void => {
  res.status(200).json({ enabled: extractor !== null });
};

export const draftInteractionHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  res.status(200).json(await draftInteraction(auth, req.body as DraftInteractionInput, new Date(), extractor, env.AI_PROMISE_MAX_DAYS));
};
