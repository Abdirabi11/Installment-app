import { createHmac } from 'node:crypto';

import { Prisma } from '@prisma/client';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

import { env } from '../config/env.js';
import { prisma } from '../db.js';
import { logWithContext } from '../observability/logger.js';
import { decrypt, encrypt } from '../security/encryption.js';
import { DomainError, ForbiddenError, UnauthorizedError } from '../security/errors.js';

const IDEMPOTENCY_HEADER = 'idempotency-key';
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000; // purged by the idempotency-gc job — §12.2
// How long a claimed-but-unfinished request blocks retries of the same key.
// Well above the 10 s business-transaction timeout, so a slow request is never
// overtaken; it only matters when a process died mid-request.
const CLAIM_LEASE_MS = 2 * 60 * 1000;

// Marks a handler as idempotency-enforcing, so a test can walk the router and
// prove that every write route carries one (test/idempotency.routes.test.ts).
export const IDEMPOTENCY_MARKER = Symbol.for('alacak-takip.idempotency');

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

// HMAC, not a bare hash: request bodies carry national IDs, tax numbers and
// the like, and an unkeyed SHA-256 of a mostly-known body is brute-forceable
// back to an 11-digit TCKN. Keyed with BLIND_INDEX_KEY under a distinct
// label, so the value is useless without the server's key.
const computeRequestHash = (req: Request): string =>
  createHmac('sha256', Buffer.from(env.BLIND_INDEX_KEY, 'base64'))
    .update(`idempotency-request:v1:${req.method}:${req.originalUrl}:${stableStringify(req.body)}`)
    .digest('hex');

type StoredBody = { enc: string } | Prisma.JsonValue;

const isEncrypted = (body: unknown): body is { enc: string } =>
  typeof body === 'object' && body !== null && !Array.isArray(body) && typeof (body as { enc?: unknown }).enc === 'string';

export type IdempotencyOptions = {
  // The response carries a secret (e.g. a temporary password): store it
  // AES-256-GCM-encrypted rather than as plain JSON, so the replay cache
  // never becomes a second, plaintext copy of it.
  sensitiveResponse?: boolean;
};

// ══════════ INV-13 — every write endpoint is idempotent under retry ══════════
// Claim first, then execute:
//   1. INSERT an IN_PROGRESS record for the key. The primary key makes this
//      the serialisation point: of two concurrent requests with one key (the
//      double-click), exactly one inserts and runs; the other sees the claim.
//   2. A request that finds a COMPLETED record for the same user and body
//      gets the stored response replayed — the handler never runs again.
//      One that finds a live IN_PROGRESS claim gets 409 + Retry-After.
//   3. On a 2xx the response is stored (COMPLETED) *before* it is sent, so no
//      retry can slip into a gap between "responded" and "recorded". On any
//      other outcome the claim is released: a failed request did nothing, and
//      the client must be able to retry it with the same key (e.g. after a
//      step-up, or once a validation problem is fixed).
// Residual gap, stated plainly: the business transaction and step 3 are not
// atomic. If the process dies after the commit but before the record is
// stored, the claim lapses after CLAIM_LEASE_MS and a retry would run again.
// Collection keeps its own unique idempotencyKey column as a DB backstop for
// exactly that case on the money path.
export const idempotent = (options: IdempotencyOptions = {}): RequestHandler => {
  const handler: RequestHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const key = req.header(IDEMPOTENCY_HEADER);
    if (!key || key.length > 255) {
      next(new DomainError('IDEMPOTENCY_KEY_REQUIRED', `${IDEMPOTENCY_HEADER} header (1–255 chars) is required`));
      return;
    }
    if (!req.auth) {
      next(new UnauthorizedError('Authentication required'));
      return;
    }
    const userId = req.auth.userId;
    const requestHash = computeRequestHash(req);

    let claimed: boolean;
    try {
      claimed = await claim(key, userId, req.originalUrl, requestHash, res);
    } catch (err) {
      next(err);
      return;
    }
    if (!claimed) {
      return; // claim() already responded (replay / 409) or failed via its own error
    }

    let settled = false;
    const release = (): Promise<unknown> =>
      prisma.idempotencyRecord
        .deleteMany({ where: { key, userId, status: 'IN_PROGRESS' } })
        .catch((err: unknown) => logWithContext('error', 'failed to release idempotency claim', { key, error: errMsg(err) }));

    // Every handler (and the error middleware) responds via res.status().json().
    const originalJson = res.json.bind(res);
    res.json = ((body: unknown) => {
      if (settled) {
        return originalJson(body);
      }
      settled = true;
      if (res.statusCode >= 200 && res.statusCode < 300) {
        const stored: StoredBody = options.sensitiveResponse
          ? { enc: encrypt(JSON.stringify(body)) }
          : (body as Prisma.JsonValue);
        void prisma.idempotencyRecord
          .updateMany({
            where: { key, userId, status: 'IN_PROGRESS' },
            data: {
              status: 'COMPLETED',
              lockedUntil: null,
              responseCode: res.statusCode,
              responseBody: stored as Prisma.InputJsonValue,
              expiresAt: new Date(Date.now() + IDEMPOTENCY_TTL_MS),
            },
          })
          .catch((err: unknown) => {
            // The request succeeded; say so. The claim stays IN_PROGRESS until
            // its lease lapses, so an immediate retry gets 409, not a re-run.
            logWithContext('error', 'failed to store idempotent response', { key, error: errMsg(err) });
          })
          .finally(() => originalJson(body));
        return res;
      }
      void release().finally(() => originalJson(body));
      return res;
    }) as typeof res.json;

    // A response that never went through res.json (e.g. a closed connection)
    // must not leave a claim blocking retries for the full lease.
    res.on('close', () => {
      if (!settled) {
        settled = true;
        void release();
      }
    });

    next();
  };
  Object.defineProperty(handler, IDEMPOTENCY_MARKER, { value: true });
  return handler;
};

// The default for every write route whose response holds no secret.
export const idempotencyMiddleware: RequestHandler = idempotent();

const errMsg = (err: unknown): unknown => (err instanceof Error ? err.message : err);

const isUniqueViolation = (err: unknown): boolean =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';

// Returns true when this request now owns the key and should run. Otherwise
// it has already answered the client (replay or 409) and returns false.
const claim = async (key: string, userId: string, endpoint: string, requestHash: string, res: Response): Promise<boolean> => {
  for (let attempt = 0; attempt < 2; attempt++) {
    const now = new Date();
    try {
      await prisma.idempotencyRecord.create({
        data: {
          key,
          userId,
          endpoint,
          requestHash,
          status: 'IN_PROGRESS',
          lockedUntil: new Date(now.getTime() + CLAIM_LEASE_MS),
          expiresAt: new Date(now.getTime() + IDEMPOTENCY_TTL_MS),
        },
      });
      return true;
    } catch (err) {
      if (!isUniqueViolation(err)) {
        throw err;
      }
    }

    const existing = await prisma.idempotencyRecord.findUnique({ where: { key } });
    if (!existing) {
      continue; // released between our insert and read — claim again
    }
    if (existing.expiresAt <= now) {
      // Expired but not yet garbage-collected: it no longer protects anything.
      await prisma.idempotencyRecord.deleteMany({ where: { key, expiresAt: { lte: now } } });
      continue;
    }
    if (existing.userId !== userId) {
      throw new ForbiddenError('Idempotency-Key belongs to a different user');
    }
    if (existing.requestHash !== requestHash) {
      throw new DomainError('IDEMPOTENCY_KEY_REUSED', 'Idempotency-Key was already used for a different request');
    }

    if (existing.status === 'COMPLETED') {
      const body: unknown = isEncrypted(existing.responseBody)
        ? JSON.parse(decrypt(existing.responseBody.enc))
        : existing.responseBody;
      res.setHeader('Idempotent-Replayed', 'true');
      res.status(existing.responseCode ?? 200).json(body);
      return false;
    }

    // IN_PROGRESS. A live lease means the original is still running.
    if (existing.lockedUntil && existing.lockedUntil > now) {
      const retryAfter = Math.max(1, Math.ceil((existing.lockedUntil.getTime() - now.getTime()) / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      res.status(409).json({
        error: { code: 'IDEMPOTENCY_REQUEST_IN_PROGRESS', message: 'A request with this Idempotency-Key is still being processed' },
      });
      return false;
    }
    // Lapsed lease: the original died mid-request. Take it over — atomically,
    // so two retries can't both do so.
    const takeover = await prisma.idempotencyRecord.updateMany({
      where: { key, status: 'IN_PROGRESS', lockedUntil: existing.lockedUntil },
      data: { lockedUntil: new Date(now.getTime() + CLAIM_LEASE_MS) },
    });
    if (takeover.count === 1) {
      return true;
    }
  }
  res.setHeader('Retry-After', '1');
  res.status(409).json({
    error: { code: 'IDEMPOTENCY_REQUEST_IN_PROGRESS', message: 'A request with this Idempotency-Key is still being processed' },
  });
  return false;
};
