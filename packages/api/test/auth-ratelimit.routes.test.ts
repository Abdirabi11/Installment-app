import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// §6.4 — refresh/logout have their own per-IP limit, separate from the
// strict login limit. Through the real app and the real Redis-backed limiter.
const envText = readFileSync(fileURLToPath(new URL('../.env', import.meta.url)), 'utf-8');
const match = /^DATABASE_URL="?(.*?)"?$/m.exec(envText);
if (!match?.[1]) throw new Error('auth-ratelimit.routes.test.ts requires DATABASE_URL in packages/api/.env');
process.env['DATABASE_URL'] = match[1];

let server: Server;
let baseUrl: string;
let resetRateLimits: () => Promise<void>;
let closeAll: () => Promise<void>;
let REFRESH_LIMIT: number;

beforeAll(async () => {
  const { createApp } = await import('../src/app.js');
  const { redis } = await import('../src/redis.js');
  ({ REFRESH_LIMIT_PER_15_MIN: REFRESH_LIMIT } = await import('../src/middlewares/rateLimit.middleware.js'));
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
    const { prisma } = await import('../src/db.js');
    await prisma.$disconnect();
  };
});

beforeEach(async () => {
  await resetRateLimits();
});

afterAll(async () => {
  await closeAll();
});

const refresh = () => fetch(`${baseUrl}/auth/refresh`, { method: 'POST' });
const login = () =>
  fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'nobody-ratelimit@example.com', password: 'wrong-password-123' }),
  });

describe('§6.4 refresh has its own limit', () => {
  it('60 refreshes per 15 min per IP are served (a sixth page reload no longer signs anyone out); the 61st gets 429', async () => {
    expect(REFRESH_LIMIT).toBe(60);
    for (let i = 1; i <= REFRESH_LIMIT; i++) {
      const res = await refresh();
      expect(res.status, `refresh #${i}`).toBe(401); // no cookie: rejected by the handler, not the limiter
    }
    expect((await refresh()).status).toBe(429);
  });

  it('refreshes never consume login attempts, and the login limit is still 5', async () => {
    for (let i = 0; i < 20; i++) await refresh();
    for (let i = 1; i <= 5; i++) {
      expect((await login()).status, `login #${i}`).toBe(401);
    }
    expect((await login()).status).toBe(429);
  });

  it('logout shares the refresh limit, not the login one', async () => {
    for (let i = 0; i < 6; i++) await login();
    expect((await login()).status).toBe(429);
    const res = await fetch(`${baseUrl}/auth/logout`, { method: 'POST' });
    expect(res.status).not.toBe(429);
  });
});
