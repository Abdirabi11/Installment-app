import { createHash } from 'node:crypto';

import type { Request } from 'express';
import rateLimit, { type RateLimitRequestHandler as RateLimitHandler } from 'express-rate-limit';
import { RedisStore, type RedisReply } from 'rate-limit-redis';

import { redis } from '../redis.js';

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

// §6.4: "Login / 2FA — 5 per 15 min per IP + per account". Two
// independent limiters stacked on the route: both must pass. IP alone is not
// enough (NAT'd offices share one IP); account alone is not enough (an
// attacker can spray many accounts from one IP).
export const authIpRateLimiter: RateLimitHandler = rateLimit({
  windowMs: 15 * MINUTE_MS,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  store: storeFor('auth-ip'),
});

// §6.4: /auth/refresh (and /auth/logout) get their own, much higher per-IP
// ceiling. The access token lives only in memory (§6.1), so every full page
// load or new tab spends one refresh — under the 5-per-15-min login limit a
// sixth reload, or a branch office behind one NAT IP, got 429 and the web
// client signed the user out. Refresh does not need the login limit's
// strictness: it guesses no password, the refresh token is 256 bits of
// randomness, rotated on every use, and a reused token revokes its whole
// family. Its own Redis prefix, so refreshes never consume login attempts.
export const REFRESH_LIMIT_PER_15_MIN = 60;
export const refreshRateLimiter: RateLimitHandler = rateLimit({
  windowMs: 15 * MINUTE_MS,
  limit: REFRESH_LIMIT_PER_15_MIN,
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

// Second-factor endpoints that run before a session exists (TOTP / recovery
// code at login, enrollment verify) key on the challenge token itself: 5
// guesses per token. A new token costs a password attempt, which
// authAccountRateLimiter already caps — so guessing a second factor from
// many IPs is still bounded per account, not just per IP.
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

// Same "5 per 15 min per account" tier, for step-up re-entry — the account
// there is the already-authenticated user (req.auth), not an email in the body.
export const authUserRateLimiter: RateLimitHandler = rateLimit({
  windowMs: 15 * MINUTE_MS,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req: Request) => (req.auth ? `user:${req.auth.userId}` : `ip:${req.ip}`),
  store: storeFor('auth-user'),
});

// §6.4: "Password reset — 3 per hour per account".
export const passwordResetRateLimiter: RateLimitHandler = rateLimit({
  windowMs: HOUR_MS,
  limit: 3,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: emailKey,
  store: storeFor('password-reset'),
});

const userOrIpKey = (req: Request): string => (req.auth ? `user:${req.auth.userId}` : `ip:${req.ip}`);

// §6.4: "Global authenticated API — 300 per minute per user". Falls back to
// per-IP until a global auth gate runs ahead of this middleware (no route
// upstream of it has necessarily populated req.auth yet).
export const globalApiRateLimiter: RateLimitHandler = rateLimit({
  windowMs: MINUTE_MS,
  limit: 300,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: userOrIpKey,
  store: storeFor('global-api'),
});

// §6.4: "Write endpoints — 60 per minute per user".
export const writeRateLimiter: RateLimitHandler = rateLimit({
  windowMs: MINUTE_MS,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: userOrIpKey,
  store: storeFor('write'),
});

// §6.4: "Report generation — 10 per hour per user, queued".
export const reportRateLimiter: RateLimitHandler = rateLimit({
  windowMs: HOUR_MS,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: userOrIpKey,
  store: storeFor('report'),
});
