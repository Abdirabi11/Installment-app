import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';

import type { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// §6.4 behind Caddy (TRUST_PROXY_HOPS=1, as docker-compose sets it): req.ip
// is the client Caddy saw, not Caddy — so staff sharing a reverse proxy do
// not share one IP rate limit, audit rows carry real addresses, and a
// client-supplied X-Forwarded-For entry cannot choose its own IP.
const envPath = fileURLToPath(new URL('../.env', import.meta.url));
const match = /^DATABASE_URL="?(.*?)"?$/m.exec(readFileSync(envPath, 'utf-8'));
if (!match?.[1]) {
  throw new Error('trust-proxy.routes.test.ts requires a real DATABASE_URL in packages/api/.env to run against');
}
process.env['DATABASE_URL'] = process.env['TEST_DATABASE_URL'] ?? match[1]; // TEST_DATABASE_URL: run against a separate test database
process.env['TRUST_PROXY_HOPS'] = '1';

const TAG = `PRX-${Date.now()}`;
const UA = 'trust-proxy-test';

let prisma: PrismaClient;
let server: Server;
let baseUrl: string;
let closeAll: () => Promise<void>;
let resetRateLimits: () => Promise<void>;
let createSession: typeof import('../src/services/session.service.js').createSession;
let userId: string;

// As Caddy forwards it: the client's own (possibly forged) X-Forwarded-For
// replaced or appended with the address Caddy actually saw, last.
const refreshVia = async (forwardedFor: string, cookie: string) =>
  fetch(`${baseUrl}/auth/refresh`, { method: 'POST', headers: { 'user-agent': UA, 'x-forwarded-for': forwardedFor, cookie } });

const freshCookie = async (): Promise<string> =>
  `refresh_token=${(await createSession(userId, { ip: null, userAgent: UA }, null)).refreshToken}`;

beforeAll(async () => {
  ({ prisma } = await import('../src/db.js'));
  ({ createSession } = await import('../src/services/session.service.js'));
  const { createApp } = await import('../src/app.js');
  const { closeEmitter } = await import('../src/realtime/emitter.js');
  const { redis } = await import('../src/redis.js');
  resetRateLimits = async () => {
    const keys = await redis.keys('rl:*');
    if (keys.length > 0) await redis.del(...keys);
  };
  server = createApp().listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  closeAll = async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await closeEmitter();
    await redis.quit();
  };
  const branch = await prisma.branch.create({ data: { code: `${TAG}-B`, name: `${TAG} Branch` } });
  userId = (
    await prisma.user.create({
      data: { email: `${TAG.toLowerCase()}@example.com`, passwordHash: 'x', fullName: `${TAG} Agent`, role: 'COLLECTION_AGENT', branchId: branch.id },
    })
  ).id;
}, 60_000);

beforeEach(async () => {
  await resetRateLimits();
});

afterAll(async () => {
  await prisma.session.deleteMany({ where: { userId } });
  await prisma.user.delete({ where: { id: userId } });
  await prisma.branch.deleteMany({ where: { code: `${TAG}-B` } });
  await resetRateLimits();
  await closeAll();
}, 60_000);

const newestSessionIp = async (): Promise<string | null> =>
  (await prisma.session.findFirstOrThrow({ where: { userId }, orderBy: { createdAt: 'desc' } })).ip;

describe('behind one trusted proxy (TRUST_PROXY_HOPS=1)', () => {
  it('records the client address the proxy saw, not the proxy', async () => {
    expect((await refreshVia('203.0.113.7', await freshCookie())).status).toBe(200);
    expect(await newestSessionIp()).toBe('203.0.113.7');
  });

  it('ignores a forged X-Forwarded-For entry: only the hop the proxy appended counts', async () => {
    expect((await refreshVia('10.0.0.1, 198.51.100.4', await freshCookie())).status).toBe(200);
    expect(await newestSessionIp()).toBe('198.51.100.4');
  });

  it('gives each client its own IP rate limit — one busy client does not lock out the office', async () => {
    // Only failed refreshes count (§6.4), so 192.0.2.10 spends its budget
    // on a token that does not exist.
    let limited = false;
    for (let i = 0; i < 80 && !limited; i++) {
      const res = await refreshVia('192.0.2.10', 'refresh_token=not-a-real-token');
      if (res.status === 429) limited = true;
    }
    expect(limited).toBe(true); // 192.0.2.10 hit the refresh limit…
    expect((await refreshVia('192.0.2.11', await freshCookie())).status).toBe(200); // …192.0.2.11 did not
  });
});
