import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';

import { logWithContext } from '../observability/logger.js';
import { DomainError, ForbiddenError, NotFoundError, UnauthorizedError } from '../security/errors.js';
import { TokenInvalidError } from '../security/jwt.js';

type ErrorBody = { error: { code: string; message: string; details?: unknown } };

// Never leaks a stack trace or raw SQL to the client — ARCHITECTURE.md §6.3.
export const errorMiddleware = (
  err: unknown,
  req: Request,
  res: Response,
  // Express requires all four params to recognise this as an error handler.
  _next: NextFunction,
): void => {
  const requestId = res.getHeader('X-Request-Id');

  if (err instanceof ZodError) {
    logWithContext('warn', 'validation failed', { requestId, issues: err.issues });
    const body: ErrorBody = { error: { code: 'VALIDATION_ERROR', message: 'Invalid request', details: err.issues } };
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
    route: req.originalUrl,
    error: err instanceof Error ? { name: err.name, message: err.message, stack: err.stack } : err,
  });
  const body: ErrorBody = { error: { code: 'INTERNAL_ERROR', message: 'Internal server error' } };
  res.status(500).json(body);
};
