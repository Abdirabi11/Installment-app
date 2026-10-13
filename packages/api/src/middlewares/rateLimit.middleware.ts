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

// §6.4: "Login / 2FA — 10 failed per 5 min per IP + 5 per 15 min per
// account". Independent limiters stacked on the route: all must pass. IP
// alone is not enough (NAT'd offices share one IP); account alone is not
// enough (an attacker can spray many accounts from one IP). The IP limiter
// counts failures only (a 4xx/5xx response): a branch office whose agents
// all sign in at 09:00 from one shared public IP must not lock itself out,
// while password guessing from that IP still stops after ten misses.
export const AUTH_IP_FAILURES_PER_5_MIN = 10;
export const authIpRateLimiter: RateLimitHandler = rateLimit({
  windowMs: 5 * MINUTE_MS,
  limit: AUTH_IP_FAILURES_PER_5_MIN,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  store: storeFor('auth-ip'),
});

// §6.4: /auth/refresh (and /auth/logout) — 30 failed per 5 min per IP, on
// their own counter. The access token lives only in memory (§6.1), so every
// full page load or new tab spends one refresh: a whole branch office behind
// one NAT IP refreshes far more often than any per-IP total could allow, so
// only failures count. Successful refreshes are free: the refresh token is
// 256 bits of randomness, rotated on every use, and a reused token revokes
// its whole family, so there is nothing to brute-force. The failure
// ceiling is looser than login's because failed refreshes are routine (an
// expired cookie, a two-tab race) and a 429 here makes the web client retry
// rather than sign out. Its own Redis prefix, so refreshes never consume
// login attempts.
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

const BEARER_PREFIX = 'Bearer ';

// True when the request carries an access token whose signature and expiry
// verify. Only a key choice rests on it: authMiddleware still checks the
// session, the user and MFA afterwards. A forged or expired token is not
// valid, so it cannot buy its way out of the per-IP bucket.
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

// §6.4: "Unauthenticated traffic — 300 per minute per IP", mounted app-wide
// ahead of every router. It is the flood guard for requests that carry no
// valid access token (login, refresh, junk, expired tokens) and it steps
// aside for authenticated requests, which are limited per user by
// globalApiRateLimiter after authMiddleware. Keying authenticated traffic on
// IP here would put a whole branch office (one shared public IP) in one
// bucket, so busy colleagues would lock each other out.
export const UNAUTHENTICATED_PER_MINUTE_PER_IP = 300;
export const unauthenticatedIpRateLimiter: RateLimitHandler = rateLimit({
  windowMs: MINUTE_MS,
  limit: UNAUTHENTICATED_PER_MINUTE_PER_IP,
  standardHeaders: true,
  legacyHeaders: false,
  skip: hasValidAccessToken,
  store: storeFor('unauth-ip'),
});

// §6.4: "Global authenticated API — 300 per minute per user". Every
// authenticated route mounts it right after authMiddleware, so req.auth is
// set and the key is the user, never the shared office IP.
export const API_PER_MINUTE_PER_USER = 300;
export const globalApiRateLimiter: RateLimitHandler = rateLimit({
  windowMs: MINUTE_MS,
  limit: API_PER_MINUTE_PER_USER,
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

// AI-assisted drafts cost money per call and are a human typing speed
// feature: 30 per 10 minutes per user is far above one agent's call rate
// and caps what a stuck "AI Fill" button or a script can spend.
export const AI_DRAFTS_PER_10_MIN = 30;
export const aiDraftRateLimiter: RateLimitHandler = rateLimit({
  windowMs: 10 * MINUTE_MS,
  limit: AI_DRAFTS_PER_10_MIN,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: userOrIpKey,
  store: storeFor('ai-draft'),
});
