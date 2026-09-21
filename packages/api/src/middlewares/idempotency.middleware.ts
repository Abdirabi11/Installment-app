import { createHash } from 'node:crypto';

import type { Prisma } from '@prisma/client';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

import { prisma } from '../db.js';
import { logWithContext } from '../observability/logger.js';
import { DomainError, ForbiddenError, UnauthorizedError } from '../security/errors.js';

const IDEMPOTENCY_HEADER = 'idempotency-key';
const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000; // purged nightly by idempotency-gc — §12.2

// Deterministic across retries regardless of client JSON key ordering.
const stableStringify = (value: unknown): string => {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(record[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
};

const computeRequestHash = (req: Request): string =>
  createHash('sha256').update(`${req.method}:${req.originalUrl}:${stableStringify(req.body)}`).digest('hex');

// INV-13: every write endpoint is idempotent under retry. This is the fast
// path (cache the response, replay it on a matching retry); Collection also
// carries its own idempotencyKey unique constraint as the hard DB-level
// backstop, since this middleware's own cache write happens just after the
// business transaction commits, not inside it.
export const idempotencyMiddleware: RequestHandler = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  const key = req.header(IDEMPOTENCY_HEADER);
  if (!key) {
    next(new DomainError('IDEMPOTENCY_KEY_REQUIRED', `${IDEMPOTENCY_HEADER} header is required`));
    return;
  }
  if (!req.auth) {
    next(new UnauthorizedError('Authentication required'));
    return;
  }
  const auth = req.auth;

  const requestHash = computeRequestHash(req);

  try {
    const existing = await prisma.idempotencyRecord.findUnique({ where: { key } });

    if (existing && existing.expiresAt > new Date()) {
      if (existing.userId !== auth.userId) {
        next(new ForbiddenError('Idempotency-Key belongs to a different user'));
        return;
      }
      if (existing.requestHash !== requestHash) {
        next(
          new DomainError(
            'IDEMPOTENCY_KEY_REUSED',
            'Idempotency-Key was already used for a different request body',
          ),
        );
        return;
      }
      res.status(existing.responseCode).json(existing.responseBody);
      return;
    }
  } catch (err) {
    next(err);
    return;
  }

  // Intercept res.json — every handler in this codebase responds via
  // res.status(...).json(...), never res.send/res.end directly.
  const originalJson = res.json.bind(res);
  res.json = ((body: unknown) => {
    if (res.statusCode < 500) {
      // Fire-and-forget: never block the response on this write, and a
      // failure here must not surface as a failure of the request that
      // already succeeded.
      prisma.idempotencyRecord
        .upsert({
          where: { key },
          create: {
            key,
            userId: auth.userId,
            endpoint: req.originalUrl,
            requestHash,
            responseCode: res.statusCode,
            responseBody: body as Prisma.InputJsonValue,
            expiresAt: new Date(Date.now() + IDEMPOTENCY_TTL_MS),
          },
          update: {
            responseCode: res.statusCode,
            responseBody: body as Prisma.InputJsonValue,
            expiresAt: new Date(Date.now() + IDEMPOTENCY_TTL_MS),
          },
        })
        .catch((err: unknown) => {
          logWithContext('error', 'failed to persist idempotency record', {
            key,
            error: err instanceof Error ? err.message : err,
          });
        });
    }
    return originalJson(body);
  }) as typeof res.json;

  next();
};
