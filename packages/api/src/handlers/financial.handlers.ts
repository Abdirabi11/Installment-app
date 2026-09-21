import type { ApplyAdvanceInput, IssueRefundInput } from '@alacak-takip/shared';
import type { Request, Response } from 'express';

import { getTraceContext } from '../middlewares/traceContext.js';
import { UnauthorizedError } from '../security/errors.js';
import { applyAdvance, issueRefund } from '../services/financial.service.js';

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

export const issueRefundHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const input = req.body as IssueRefundInput;
  const refund = await issueRefund(auth, input, getTraceContext(), requestMeta(req), new Date());
  res.status(201).json(refund);
};

export const applyAdvanceHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const input = req.body as ApplyAdvanceInput;
  const result = await applyAdvance(auth, input, getTraceContext(), requestMeta(req), new Date());
  res.status(201).json(result);
};
