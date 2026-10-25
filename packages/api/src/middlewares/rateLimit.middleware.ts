import { createHash } from 'node:crypto';

import type { Request } from 'express';
import rateLimit, { type RateLimitRequestHandler as RateLimitHandler } from 'express-rate-limit';
import { RedisStore, type RedisReply } from 'rate-limit-redis';

import { redis } from '../redis.js';
import { verifyAccessToken } from '../security/jwt.js';

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

const storeFor = (prefix: string): RedisStore =>
  new RedisStore({
    prefix: `rl:${prefix}:`,
    sendCommand: (...args: string[]) => {
      const [command, ...rest] = args;
      if (!command) {
        throw new Error('rate-limit-redis called sendCommand with no command');
      }
      return redis.call(command, ...rest) as Promise<RedisReply>;
    },
  });








export const AUTH_IP_FAILURES_PER_5_MIN = 10;
export const authIpRateLimiter: RateLimitHandler = rateLimit({
  windowMs: 5 * MINUTE_MS,
  limit: AUTH_IP_FAILURES_PER_5_MIN,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  store: storeFor('auth-ip'),
});












export const REFRESH_FAILURES_PER_5_MIN = 30;
export const refreshRateLimiter: RateLimitHandler = rateLimit({
  windowMs: 5 * MINUTE_MS,
  limit: REFRESH_FAILURES_PER_5_MIN,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  store: storeFor('auth-refresh'),
});

const emailKey = (req: Request): string => {
  const body = req.body as { email?: unknown } | undefined;
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : undefined;
  return email && email.length > 0 ? `acct:${email}` : `ip:${req.ip}`;
};

export const authAccountRateLimiter: RateLimitHandler = rateLimit({
  windowMs: 15 * MINUTE_MS,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: emailKey,
  store: storeFor('auth-account'),
});






const challengeKey = (req: Request): string => {
  const body = req.body as { mfaToken?: unknown; enrollmentToken?: unknown } | undefined;
  const token = typeof body?.mfaToken === 'string' ? body.mfaToken : body?.enrollmentToken;
  return typeof token === 'string' && token.length > 0
    ? `chal:${createHash('sha256').update(token).digest('hex')}`
    : `ip:${req.ip}`;
};

export const authChallengeRateLimiter: RateLimitHandler = rateLimit({
  windowMs: 15 * MINUTE_MS,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: challengeKey,
  store: storeFor('auth-challenge'),
});



export const authUserRateLimiter: RateLimitHandler = rateLimit({
  windowMs: 15 * MINUTE_MS,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req: Request) => (req.auth ? `user:${req.auth.userId}` : `ip:${req.ip}`),
  store: storeFor('auth-user'),
});


export const passwordResetRateLimiter: RateLimitHandler = rateLimit({
  windowMs: HOUR_MS,
  limit: 3,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: emailKey,
  store: storeFor('password-reset'),
});

const userOrIpKey = (req: Request): string => (req.auth ? `user:${req.auth.userId}` : `ip:${req.ip}`);

const BEARER_PREFIX = 'Bearer ';





const hasValidAccessToken = async (req: Request): Promise<boolean> => {
  const header = req.header('authorization');
  if (!header?.startsWith(BEARER_PREFIX)) return false;
  try {
    await verifyAccessToken(header.slice(BEARER_PREFIX.length));
    return true;
  } catch {
    return false;
  }
};








export const UNAUTHENTICATED_PER_MINUTE_PER_IP = 300;
export const unauthenticatedIpRateLimiter: RateLimitHandler = rateLimit({
  windowMs: MINUTE_MS,
  limit: UNAUTHENTICATED_PER_MINUTE_PER_IP,
  standardHeaders: true,
  legacyHeaders: false,
  skip: hasValidAccessToken,
  store: storeFor('unauth-ip'),
});




export const API_PER_MINUTE_PER_USER = 300;
export const globalApiRateLimiter: RateLimitHandler = rateLimit({
  windowMs: MINUTE_MS,
  limit: API_PER_MINUTE_PER_USER,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: userOrIpKey,
  store: storeFor('global-api'),
});


export const writeRateLimiter: RateLimitHandler = rateLimit({
  windowMs: MINUTE_MS,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: userOrIpKey,
  store: storeFor('write'),
});


export const reportRateLimiter: RateLimitHandler = rateLimit({
  windowMs: HOUR_MS,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: userOrIpKey,
  store: storeFor('report'),
});




export const AI_DRAFTS_PER_10_MIN = 30;
export const aiDraftRateLimiter: RateLimitHandler = rateLimit({
  windowMs: 10 * MINUTE_MS,
  limit: AI_DRAFTS_PER_10_MIN,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: userOrIpKey,
  store: storeFor('ai-draft'),
});
