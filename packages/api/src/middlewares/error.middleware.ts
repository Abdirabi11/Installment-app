import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';

import { loggableRoute, logWithContext } from '../observability/logger.js';
import { writeSecurityEvent } from '../services/audit.service.js';
import {
  ConflictError,
  DomainError,
  ForbiddenError,
  NotFoundError,
  PayloadTooLargeError,
  ScopeDeniedError,
  ServiceUnavailableError,
  StorageUnavailableError,
  UnauthorizedError,
} from '../security/errors.js';
import { TokenInvalidError } from '../security/jwt.js';

type ErrorBody = { error: { code: string; message: string; details?: unknown } };


export const errorMiddleware = async (
  err: unknown,
  req: Request,
  res: Response,
  
  _next: NextFunction,
): Promise<void> => {
  const requestId = res.getHeader('X-Request-Id');

  if (err instanceof ZodError) {
    logWithContext('warn', 'validation failed', { requestId, issues: err.issues });
    const body: ErrorBody = { error: { code: 'VALIDATION_ERROR', message: 'Invalid request', details: err.issues } };
    res.status(400).json(body);
    return;
  }

  if (err instanceof PayloadTooLargeError) {
    
    
    res.setHeader('Connection', 'close');
    const body: ErrorBody = { error: { code: 'DOCUMENT_TOO_LARGE', message: err.message } };
    res.status(413).json(body);
    return;
  }

  if (err instanceof StorageUnavailableError) {
    logWithContext('error', 'object storage unavailable', { requestId, error: err.message });
    const body: ErrorBody = { error: { code: 'STORAGE_UNAVAILABLE', message: 'Document storage is unavailable; try again' } };
    res.status(503).json(body);
    return;
  }

  if (err instanceof ServiceUnavailableError) {
    const body: ErrorBody = { error: { code: err.code, message: err.message } };
    res.status(503).json(body);
    return;
  }

  if (err instanceof ConflictError) {
    const body: ErrorBody = { error: { code: err.code, message: err.message, ...(err.details !== undefined ? { details: err.details } : {}) } };
    res.status(409).json(body);
    return;
  }

  if (err instanceof DomainError) {
    const body: ErrorBody = { error: { code: err.code, message: err.message } };
    res.status(422).json(body);
    return;
  }

  if (err instanceof UnauthorizedError || err instanceof TokenInvalidError) {
    const body: ErrorBody = { error: { code: 'UNAUTHORIZED', message: err.message } };
    res.status(401).json(body);
    return;
  }

  
  
  
  
  
  if (err instanceof ScopeDeniedError) {
    try {
      await writeSecurityEvent({
        eventType: 'PERMISSION_DENIED',
        userId: req.auth?.userId ?? null,
        entityType: err.entityType,
        entityId: err.entityId,
        ip: req.ip ?? null,
        userAgent: req.header('user-agent') ?? null,
        requestId: typeof requestId === 'string' ? requestId : null,
        note: `OUT_OF_SCOPE ${req.method} ${req.route?.path ?? req.path}`,
      });
    } catch (auditErr: unknown) {
      logWithContext('error', 'failed to write scope-denial security event', {
        requestId,
        error: auditErr instanceof Error ? auditErr.message : auditErr,
      });
    }
  }

  if (err instanceof ForbiddenError) {
    const body: ErrorBody = { error: { code: err.code, message: err.message } };
    res.status(403).json(body);
    return;
  }

  if (err instanceof NotFoundError) {
    const body: ErrorBody = { error: { code: 'NOT_FOUND', message: err.message } };
    res.status(404).json(body);
    return;
  }

  logWithContext('error', 'unhandled error', {
    requestId,
    route: loggableRoute(req.originalUrl),
    error: err instanceof Error ? { name: err.name, message: err.message, stack: err.stack } : err,
  });
  const body: ErrorBody = { error: { code: 'INTERNAL_ERROR', message: 'Internal server error' } };
  res.status(500).json(body);
};
