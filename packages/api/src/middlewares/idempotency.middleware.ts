import { createHmac } from 'node:crypto';

import { Prisma } from '@prisma/client';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

import { env } from '../config/env.js';
import { prisma } from '../db.js';
import { logWithContext } from '../observability/logger.js';
import { decrypt, encrypt } from '../security/encryption.js';
import { DomainError, ForbiddenError, UnauthorizedError } from '../security/errors.js';

const IDEMPOTENCY_HEADER = 'idempotency-key';
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000; 



const CLAIM_LEASE_MS = 2 * 60 * 1000;



export const IDEMPOTENCY_MARKER = Symbol.for('alacak-takip.idempotency');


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
  createHmac('sha256', Buffer.from(env.BLIND_INDEX_KEY, 'base64'))
    .update(`idempotency-request:v1:${req.method}:${req.originalUrl}:${stableStringify(req.body)}`)
    .digest('hex');

type StoredBody = { enc: string } | Prisma.JsonValue;

const isEncrypted = (body: unknown): body is { enc: string } =>
  typeof body === 'object' && body !== null && !Array.isArray(body) && typeof (body as { enc?: unknown }).enc === 'string';

export type IdempotencyOptions = {
  
  
  
  sensitiveResponse?: boolean;
};



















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
      return; 
    }

    let settled = false;
    const release = (): Promise<unknown> =>
      prisma.idempotencyRecord
        .deleteMany({ where: { key, userId, status: 'IN_PROGRESS' } })
        .catch((err: unknown) => logWithContext('error', 'failed to release idempotency claim', { key, error: errMsg(err) }));

    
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
            
            
            logWithContext('error', 'failed to store idempotent response', { key, error: errMsg(err) });
          })
          .finally(() => originalJson(body));
        return res;
      }
      void release().finally(() => originalJson(body));
      return res;
    }) as typeof res.json;

    
    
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


export const idempotencyMiddleware: RequestHandler = idempotent();

const errMsg = (err: unknown): unknown => (err instanceof Error ? err.message : err);

const isUniqueViolation = (err: unknown): boolean =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';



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
      continue; 
    }
    if (existing.expiresAt <= now) {
      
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

    
    if (existing.lockedUntil && existing.lockedUntil > now) {
      const retryAfter = Math.max(1, Math.ceil((existing.lockedUntil.getTime() - now.getTime()) / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      res.status(409).json({
        error: { code: 'IDEMPOTENCY_REQUEST_IN_PROGRESS', message: 'A request with this Idempotency-Key is still being processed' },
      });
      return false;
    }
    
    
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
