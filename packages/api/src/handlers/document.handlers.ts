import type { DocumentIdParamInput, SearchDocumentInput, UploadDocumentQueryInput } from '@alacak-takip/shared';
import type { Request, Response } from 'express';

import { getTraceContext } from '../middlewares/traceContext.js';
import { UnauthorizedError } from '../security/errors.js';
import { readBoundedBody } from '../files/uploadBody.js';
import { getDownloadUrl, searchDocuments, uploadDocument } from '../services/document.service.js';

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

// §18: the file is the raw request body; its metadata is in the query. The
// body is handed to the service as a reader rather than read here, so the
// service can check scope before accepting a single byte.
export const uploadDocumentHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const input = req.query as unknown as UploadDocumentQueryInput;
  const document = await uploadDocument(
    auth,
    input,
    req.header('content-type'),
    (maxBytes) => readBoundedBody(req, maxBytes),
    getTraceContext(),
    requestMeta(req),
  );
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
