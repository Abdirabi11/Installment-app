import type { CancelFileInput, CreateFileInput, IdParamInput, SearchFileInput } from '@alacak-takip/shared';
import type { Request, Response } from 'express';

import { getTraceContext } from '../middlewares/traceContext.js';
import { UnauthorizedError } from '../security/errors.js';
import { createFile, getFileById, searchFiles } from '../services/file.service.js';
import { cancelFile } from '../services/fileLifecycle.service.js';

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

export const createFileHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const input = req.body as CreateFileInput;
  // "Today" computed once per request and threaded down — §4.2.
  const file = await createFile(auth, input, getTraceContext(), requestMeta(req), new Date());
  res.status(201).json(file);
};

export const getFileHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const { id } = req.params as unknown as IdParamInput;
  const file = await getFileById(auth, id);
  res.status(200).json(file);
};

export const searchFilesHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const query = req.query as unknown as SearchFileInput;
  const result = await searchFiles(auth, query);
  res.status(200).json(result);
};

export const cancelFileHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const { id } = req.params as unknown as IdParamInput;
  const result = await cancelFile(auth, id, req.body as CancelFileInput, getTraceContext(), requestMeta(req), new Date());
  res.status(200).json(result);
};
