import type { AdminReasonInput, CreateWebhookSubscriptionInput, WebhookIdParamInput } from '@alacak-takip/shared';
import type { Request, Response } from 'express';

import { env } from '../config/env.js';
import { getTraceContext } from '../middlewares/traceContext.js';
import { UnauthorizedError } from '../security/errors.js';
import { createWebhookSubscription, disableWebhookSubscription, listWebhookSubscriptions } from '../webhooks/webhook.service.js';

// Every route in webhook.routes.ts runs rbacMiddleware first — SYSTEM_ADMIN
// only (§19; CREATE_WEBHOOK additionally needs a fresh TOTP step-up).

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

// The signing secret is in this response and nowhere else.
export const createWebhookHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const result = await createWebhookSubscription(
    auth,
    req.body as CreateWebhookSubscriptionInput,
    { allowLocalTargets: env.WEBHOOK_ALLOW_LOCAL_TARGETS },
    getTraceContext(),
    requestMeta(req),
  );
  res.status(201).json(result);
};

export const listWebhooksHandler = async (_req: Request, res: Response): Promise<void> => {
  res.status(200).json(await listWebhookSubscriptions());
};

export const disableWebhookHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const { webhookId } = req.params as unknown as WebhookIdParamInput;
  const { reason } = req.body as AdminReasonInput;
  res.status(200).json(await disableWebhookSubscription(auth, webhookId, reason, getTraceContext(), requestMeta(req)));
};
