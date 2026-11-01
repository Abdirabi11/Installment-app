import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';

import { loggableRoute, logWithContext } from '../observability/logger.js';
import { writeSecurityEvent } from '../services/audit.service.js';
import {
  BadRequestError,
  ConflictError,
  DomainError,
  ForbiddenError,
  NotFoundError,
  PayloadTooLargeError,
  ScopeDeniedError,
  TooManyRequestsError,
  ServiceUnavailableError,
  StorageUnavailableError,
  UnauthorizedError,
} from '../security/errors.js';
import { TokenInvalidError } from '../security/jwt.js';

type ErrorBody = { error: { code: string; message: string; details?: unknown } };

// Never leaks a stack trace or raw SQL to the client — ARCHITECTURE.md §6.3.
export const errorMiddleware = async (
  err: unknown,
  req: Request,
  res: Response,
  // Express requires all four params to recognise this as an error handler.
  _next: NextFunction,
): Promise<void> => {
  const requestId = res.getHeader('X-Request-Id');

  if (err instanceof ZodError) {
    logWithContext('warn', 'validation failed', { requestId, issues: err.issues });
    const body: ErrorBody = { error: { code: 'VALIDATION_ERROR', message: 'Invalid request', details: err.issues } };
    res.status(400).json(body);
    return;
  }

  const parserErrorType =
    typeof err === 'object' && err !== null && typeof (err as { type?: unknown }).type === 'string'
      ? (err as { type: string }).type
      : undefined;

  if (parserErrorType === 'entity.parse.failed') {
    const body: ErrorBody = { error: { code: 'INVALID_JSON', message: 'Malformed JSON body' } };
    res.status(400).json(body);
    return;
  }

  if (parserErrorType === 'entity.too.large') {
    res.setHeader('Connection', 'close');
    const body: ErrorBody = { error: { code: 'PAYLOAD_TOO_LARGE', message: 'Request body too large' } };
    res.status(413).json(body);
    return;
  }

  if (err instanceof PayloadTooLargeError) {
    // Closing the connection is what actually stops an oversized upload: the
    // client may still be sending, and nothing more of it should be read.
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

  if (err instanceof BadRequestError) {
    const body: ErrorBody = { error: { code: err.code, message: err.message } };
    res.status(400).json(body);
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

  // §14 "failed authorization attempts" / §14.1 "permission denials". A scope
  // denial is thrown from inside the business transaction, which has rolled
  // back by the time we get here — so this is the earliest point an audit
  // row for it can actually persist. Awaited, not fire-and-forget; if the
  // audit write itself fails, that is logged and the client still gets 403.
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

  if (err instanceof TooManyRequestsError) {
    const body: ErrorBody = { error: { code: err.code, message: err.message } };
    res.setHeader('Retry-After', String(err.retryAfterSeconds));
    res.status(429).json(body);
    return;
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
