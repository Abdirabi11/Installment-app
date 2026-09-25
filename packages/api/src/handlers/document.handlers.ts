import type {
  DocumentIdParamInput,
  RegisterDocumentInput,
  RequestUploadUrlInput,
  SearchDocumentInput,
} from '@alacak-takip/shared';
import type { Request, Response } from 'express';

import { getTraceContext } from '../middlewares/traceContext.js';
import { UnauthorizedError } from '../security/errors.js';
import { getDownloadUrl, registerDocument, requestUploadUrl, searchDocuments } from '../services/document.service.js';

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

export const requestUploadUrlHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const input = req.body as RequestUploadUrlInput;
  const result = await requestUploadUrl(auth, input);
  res.status(200).json(result);
};

export const registerDocumentHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const input = req.body as RegisterDocumentInput;
  const document = await registerDocument(auth, input, getTraceContext(), requestMeta(req));
  res.status(201).json(document);
};

export const getDownloadUrlHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const { documentId } = req.params as unknown as DocumentIdParamInput;
  const result = await getDownloadUrl(auth, documentId, getTraceContext(), requestMeta(req));
  res.status(200).json(result);
};

export const searchDocumentsHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const query = req.query as unknown as SearchDocumentInput;
  const result = await searchDocuments(auth, query);
  res.status(200).json(result);
};
