import type { ActivatePlanInput, CreatePlanInput, FileIdParamInput, FilePlanIdParamInput } from '@alacak-takip/shared';
import type { Request, Response } from 'express';

import { getTraceContext } from '../middlewares/traceContext.js';
import { UnauthorizedError } from '../security/errors.js';
import { activatePlan, createPlan, getActivePlan, listPlanVersions } from '../services/plan.service.js';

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

export const createPlanHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const { fileId } = req.params as unknown as { fileId: string };
  const input = req.body as CreatePlanInput;
  const plan = await createPlan(auth, fileId, input, getTraceContext(), requestMeta(req));
  res.status(201).json(plan);
};

export const getActivePlanHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const { fileId } = req.params as unknown as FileIdParamInput;
  const plan = await getActivePlan(auth, fileId);
  res.status(200).json(plan);
};

// The file history: every plan version that was in force, newest first.
export const listPlanVersionsHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const { fileId } = req.params as unknown as FileIdParamInput;
  res.status(200).json({ items: await listPlanVersions(auth, fileId) });
};

export const activatePlanHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const { fileId, planId } = req.params as unknown as FilePlanIdParamInput;
  const input = req.body as ActivatePlanInput;
  // "Today" computed once per request and threaded down — §4.2.
  const plan = await activatePlan(auth, fileId, planId, input, getTraceContext(), requestMeta(req), new Date());
  res.status(200).json(plan);
};
