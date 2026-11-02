import type {
  ApproveChangeRequestInput,
  ChangeRequestPreviewInput,
  CreateChangeRequestInput,
  IdParamInput,
  ListChangeRequestsQuery,
  RejectChangeRequestInput,
  UpdateSystemSettingsInput,
} from '@alacak-takip/shared';
import type { Request, Response } from 'express';

import { getTraceContext } from '../middlewares/traceContext.js';
import { UnauthorizedError } from '../security/errors.js';
import {
  approveChangeRequest,
  cancelChangeRequest,
  changeRequestApproverAvailability,
  countActionableChangeRequests,
  createChangeRequest,
  getChangeRequest,
  listChangeRequests,
  listFileChangeRequests,
  previewChangeRequest,
  rejectChangeRequest,
} from '../services/changeRequest.service.js';
import { getSystemSettings, updateSystemSettings } from '../services/settings.service.js';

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

const idOf = (req: Request): string => (req.params as unknown as IdParamInput).id;

export const previewChangeRequestHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  res.status(200).json(await previewChangeRequest(auth, idOf(req), req.body as ChangeRequestPreviewInput, requestMeta(req), new Date()));
};

export const createChangeRequestHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  res.status(201).json(await createChangeRequest(auth, idOf(req), req.body as CreateChangeRequestInput, getTraceContext(), requestMeta(req), new Date()));
};

export const changeRequestApproversHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  res.status(200).json(await changeRequestApproverAvailability(auth, idOf(req), new Date()));
};

export const listFileChangeRequestsHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  res.status(200).json({ items: await listFileChangeRequests(auth, idOf(req), new Date()) });
};

export const listChangeRequestsHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  res.status(200).json(await listChangeRequests(auth, req.query as unknown as ListChangeRequestsQuery, new Date()));
};

export const countChangeRequestsHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  res.status(200).json(await countActionableChangeRequests(auth, new Date()));
};

export const getChangeRequestHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  res.status(200).json(await getChangeRequest(auth, idOf(req), new Date()));
};

export const approveChangeRequestHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  res.status(200).json(await approveChangeRequest(auth, idOf(req), req.body as ApproveChangeRequestInput, getTraceContext(), requestMeta(req), new Date()));
};

export const rejectChangeRequestHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  res.status(200).json(await rejectChangeRequest(auth, idOf(req), req.body as RejectChangeRequestInput, getTraceContext(), requestMeta(req), new Date()));
};

export const cancelChangeRequestHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  res.status(200).json(await cancelChangeRequest(auth, idOf(req), getTraceContext(), requestMeta(req), new Date()));
};

export const getSystemSettingsHandler = async (_req: Request, res: Response): Promise<void> => {
  res.status(200).json(await getSystemSettings());
};

export const updateSystemSettingsHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  res.status(200).json(await updateSystemSettings(auth, req.body as UpdateSystemSettingsInput, getTraceContext(), requestMeta(req), new Date()));
};
