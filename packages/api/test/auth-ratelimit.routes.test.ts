import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';

import type { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// §6.4 — the auth tier. Login / 2FA: 10 failed attempts per 5 min per IP
// (successes are free, so a branch office signing in together from one
// shared IP never locks itself out) plus 5 per 15 min per account.
// Refresh / logout: their own counter, 30 failures per 5 min per IP.
// Through the real app and the real Redis-backed limiter; every request
// here comes from 127.0.0.1, i.e. one shared office IP.
const envText = readFileSync(fileURLToPath(new URL('../.env', import.meta.url)), 'utf-8');
const match = /^DATABASE_URL="?(.*?)"?$/m.exec(envText);
if (!match?.[1]) throw new Error('auth-ratelimit.routes.test.ts requires DATABASE_URL in packages/api/.env');
process.env['DATABASE_URL'] = process.env['TEST_DATABASE_URL'] ?? match[1]; // TEST_DATABASE_URL: run against a separate test database

const TAG = `ARL-${Date.now()}`;
const PASSWORD = 'Correct-Horse-Battery-2026!';

let prisma: PrismaClient;
let server: Server;
let baseUrl: string;
let resetRateLimits: () => Promise<void>;
let closeAll: () => Promise<void>;
let createSession: typeof import('../src/services/session.service.js').createSession;
let AUTH_IP_FAILURES: number;
let REFRESH_FAILURES: number;
let branchId: string;
let userEmail: string;
let userId: string;

beforeAll(async () => {
  ({ prisma } = await import('../src/db.js'));
  ({ createSession } = await import('../src/services/session.service.js'));
  const { hashPassword } = await import('../src/security/password.js');
  const { createApp } = await import('../src/app.js');
  const { redis } = await import('../src/redis.js');
  ({ AUTH_IP_FAILURES_PER_5_MIN: AUTH_IP_FAILURES, REFRESH_FAILURES_PER_5_MIN: REFRESH_FAILURES } = await import(
    '../src/middlewares/rateLimit.middleware.js'
  ));
  resetRateLimits = async () => {
    const keys = await redis.keys('rl:*');
    if (keys.length > 0) await redis.del(...keys);
  };
  server = createApp().listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  closeAll = async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await resetRateLimits();
    await redis.quit();
    await prisma.$disconnect();
  };

  // A collection agent (no mandatory MFA): a correct password logs straight in.
  branchId = (await prisma.branch.create({ data: { code: `${TAG}-B`, name: `${TAG} Branch` } })).id;
  userEmail = `${TAG.toLowerCase()}@example.com`;
  userId = (
    await prisma.user.create({
      data: {
        email: userEmail,
        passwordHash: await hashPassword(PASSWORD),
        fullName: `${TAG} Agent`,
        role: 'COLLECTION_AGENT',
        branchId,
        mustChangePassword: false,
        isActive: true,
      },
    })
  ).id;
}, 60_000);

beforeEach(async () => {
  await resetRateLimits();
});

afterAll(async () => {
  await prisma.session.deleteMany({ where: { userId } });
  await prisma.user.delete({ where: { id: userId } });
  await prisma.branch.delete({ where: { id: branchId } });
  await closeAll();
}, 60_000);

const refresh = (cookie?: string) =>
  fetch(`${baseUrl}/auth/refresh`, { method: 'POST', ...(cookie ? { headers: { cookie } } : {}) });
const login = (email: string, password = 'wrong-password-123') =>
  fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
// A different, unknown account per attempt, so only the per-IP limiter can
// be the one that trips.
let n = 0;
const sprayLogin = () => login(`nobody-${TAG.toLowerCase()}-${++n}@example.com`);

describe('§6.4 login: 10 failed attempts per 5 min per IP', () => {
  it('ten failures from one IP are answered; the eleventh gets 429', async () => {
    expect(AUTH_IP_FAILURES).toBe(10);
    for (let i = 1; i <= AUTH_IP_FAILURES; i++) {
      expect((await sprayLogin()).status, `failure #${i}`).toBe(401);
    }
    expect((await sprayLogin()).status).toBe(429);
  });

  it('successful logins do not count: an office signing in together from one IP is never locked out', async () => {
    for (let i = 1; i < AUTH_IP_FAILURES; i++) await sprayLogin(); // nine failures
    for (let i = 1; i <= 3; i++) {
      expect((await login(userEmail, PASSWORD)).status, `success #${i}`).toBe(200);
    }
    expect((await sprayLogin()).status).toBe(401); // the tenth failure still goes through
    expect((await sprayLogin()).status).toBe(429);
  });

  it('the per-account limit still stops guessing one account at 5, whatever the IP budget', async () => {
    const email = `target-${TAG.toLowerCase()}@example.com`;
    for (let i = 1; i <= 5; i++) {
      expect((await login(email)).status, `attempt #${i}`).toBe(401);
    }
    expect((await login(email)).status).toBe(429);
  });
});

describe('§6.4 refresh / logout: their own counter, 30 failures per 5 min per IP', () => {
  it('thirty failed refreshes are answered; the thirty-first gets 429', async () => {
    expect(REFRESH_FAILURES).toBe(30);
    for (let i = 1; i <= REFRESH_FAILURES; i++) {
      expect((await refresh()).status, `refresh #${i}`).toBe(401); // no cookie: rejected by the handler, not the limiter
    }
    expect((await refresh()).status).toBe(429);
  });

  it('successful refreshes are free: a whole office reloading pages from one IP is never refused', async () => {
    let cookie = `refresh_token=${(await createSession(userId, { ip: null, userAgent: TAG }, null)).refreshToken}`;
    for (let i = 1; i <= REFRESH_FAILURES + 20; i++) {
      const res = await refresh(cookie);
      expect(res.status, `refresh #${i}`).toBe(200);
      const next = res.headers.get('set-cookie')?.split(';')[0];
      if (next) cookie = next;
    }
  });

  it('refreshes never consume login attempts', async () => {
    for (let i = 0; i < 20; i++) await refresh();
    for (let i = 1; i <= AUTH_IP_FAILURES; i++) {
      expect((await sprayLogin()).status, `login #${i}`).toBe(401);
    }
    expect((await sprayLogin()).status).toBe(429);
  });

  it('logout shares the refresh counter, not the login one', async () => {
    for (let i = 0; i <= AUTH_IP_FAILURES; i++) await sprayLogin();
    expect((await sprayLogin()).status).toBe(429);
    const res = await fetch(`${baseUrl}/auth/logout`, { method: 'POST' });
    expect(res.status).not.toBe(429);
  });
});
