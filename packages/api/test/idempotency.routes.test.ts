import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';

import type { PrismaClient, Role as RoleType } from '@prisma/client';
import type { Express } from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { uniqueTestPhone, uniqueTestTckn } from './support/identity.js';

// INV-13 — "every write endpoint is idempotent under retry" — through the
// real app against live Postgres and Redis. The scenario that matters: a
// double-click on a bad connection sends the same request twice, at once.
const envPath = fileURLToPath(new URL('../.env', import.meta.url));
const match = /^DATABASE_URL="?(.*?)"?$/m.exec(readFileSync(envPath, 'utf-8'));
if (!match?.[1]) {
  throw new Error('idempotency.routes.test.ts requires a real DATABASE_URL in packages/api/.env to run against');
}
process.env['DATABASE_URL'] = process.env['TEST_DATABASE_URL'] ?? match[1]; // TEST_DATABASE_URL: run against a separate test database

const TAG = `IDEM-${Date.now()}`;
const today = { year: new Date().getUTCFullYear(), month: new Date().getUTCMonth() + 1, day: new Date().getUTCDate() };

let prisma: PrismaClient;
let Role: typeof RoleType;
let app: Express;
let server: Server;
let baseUrl: string;
let closeAll: () => Promise<void>;
let resetRateLimits: () => Promise<void>;
let IDEMPOTENCY_MARKER: symbol;

type Actor = { id: string; token: string };
let branch: { id: string };
let agent: Actor;
let otherAgent: Actor;
let admin: Actor;
let customer: { id: string };
let file: { id: string };
const userIds: string[] = [];

type Res = { status: number; body: Record<string, unknown> & { error?: { code: string } }; headers: Headers };

const call = async (method: 'POST' | 'PATCH', path: string, actor: Actor, body: unknown, key?: string): Promise<Res> => {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${actor.token}`,
      'content-type': 'application/json',
      ...(key ? { 'idempotency-key': key } : {}),
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : {}) as Res['body'], headers: res.headers };
};

const makeActor = async (role: RoleType, name: string, withBranch: boolean): Promise<Actor> => {
  const { signAccessToken } = await import('../src/security/jwt.js');
  const user = await prisma.user.create({
    data: {
      email: `${TAG.toLowerCase()}-${name}@example.com`,
      passwordHash: 'x',
      fullName: `${TAG} ${name}`,
      role,
      branchId: withBranch ? branch.id : null,
    },
  });
  userIds.push(user.id);
  const now = new Date();
  const session = await prisma.session.create({
    data: {
      userId: user.id,
      refreshTokenHash: `${TAG}-${name}-${randomUUID()}`,
      familyId: randomUUID(),
      expiresAt: new Date(now.getTime() + 60 * 60 * 1000),
      mfaAt: now,
      stepUpAt: now,
    },
  });
  const token = await signAccessToken({ sub: user.id, role, branchId: withBranch ? branch.id : null, sessionId: session.id, mfa: true });
  return { id: user.id, token };
};

beforeAll(async () => {
  ({ prisma } = await import('../src/db.js'));
  ({ Role } = await import('@prisma/client'));
  ({ IDEMPOTENCY_MARKER } = await import('../src/middlewares/idempotency.middleware.js'));
  const { createApp } = await import('../src/app.js');
  const { redis } = await import('../src/redis.js');
  const { exportQueue } = await import('../src/jobs/queues.js');

  resetRateLimits = async () => {
    const keys = await redis.keys('rl:*');
    if (keys.length > 0) await redis.del(...keys);
  };

  app = createApp();
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  closeAll = async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await exportQueue.close();
    await redis.quit();
  };

  branch = await prisma.branch.create({ data: { code: `${TAG}-B`, name: `${TAG} Branch` } });
  agent = await makeActor(Role.COLLECTION_AGENT, 'agent', true);
  otherAgent = await makeActor(Role.COLLECTION_AGENT, 'other', true);
  admin = await makeActor(Role.SYSTEM_ADMIN, 'admin', false);
  customer = await prisma.customer.create({
    data: { customerNo: `${TAG}-C0`, type: 'INDIVIDUAL', fullName: `${TAG} Customer`, phone: uniqueTestPhone(), branchId: branch.id, assignedUserId: agent.id },
  });
  file = await prisma.receivableFile.create({
    data: {
      fileNo: `${TAG}-F0`,
      customerId: customer.id,
      branchId: branch.id,
      assignedUserId: agent.id,
      type: 'TEDAVI',
      currency: 'TRY',
      totalAmount: '1000.00',
      status: 'ACTIVE',
    },
  });
}, 60_000);

beforeEach(async () => {
  await resetRateLimits();
});

afterAll(async () => {
  await prisma.idempotencyRecord.deleteMany({ where: { OR: [{ userId: { in: userIds } }, { key: { startsWith: TAG } }] } });
  await prisma.collectionTask.deleteMany({ where: { customerId: customer.id } });
  await prisma.paymentPromise.deleteMany({ where: { customer: { branchId: branch.id } } });
  await prisma.receivableFile.deleteMany({ where: { branchId: branch.id } });
  await prisma.customer.deleteMany({ where: { branchId: branch.id } });
  const created = await prisma.user.findMany({ where: { email: { startsWith: `${TAG.toLowerCase()}-created` } }, select: { id: true } });
  const ids = [...userIds, ...created.map((u) => u.id)];
  await prisma.session.deleteMany({ where: { userId: { in: ids } } });
  await prisma.user.deleteMany({ where: { id: { in: ids } } });
  await prisma.branch.deleteMany({ where: { id: branch.id } });
  await resetRateLimits();
  await closeAll();
  await prisma.$disconnect();
}, 60_000);

// ── Structure: no write route can be added without idempotency ────────────

// Routes deliberately without Idempotency-Key, each for a stated reason.
// Adding a write route anywhere else without the middleware fails this test.
const EXEMPT: Record<string, string> = {
  'POST /auth/login': 'pre-authentication; the middleware keys records per user',
  'POST /auth/login/totp': 'pre-authentication; the challenge token is itself single-use state',
  'POST /auth/login/recovery-code': 'pre-authentication; recovery codes are consumed atomically',
  'POST /auth/login/enroll/start': 'pre-authentication; response is a TOTP secret, which must not be cached',
  'POST /auth/login/enroll/verify': 'pre-authentication; compare-and-swap on the pending secret; response holds recovery codes',
  'POST /auth/refresh': 'refresh-token rotation is its own compare-and-swap with reuse detection',
  'POST /auth/logout': 'naturally idempotent (revoking a revoked session is a no-op, always 204)',
  'POST /auth/step-up': 'naturally idempotent (sets stepUpAt); TOTP replay protection refuses a resent code',
  'POST /auth/totp/enroll/start': 'response is a TOTP secret, which must not be cached',
  'POST /auth/totp/enroll/verify': 'compare-and-swap on the pending secret; response holds recovery codes',
  'POST /auth/password': 'request hash would cover two passwords; a resend fails CURRENT_PASSWORD_INCORRECT harmlessly',
  'POST /customers/search': 'a read: POST only so identity numbers stay out of URLs (KVKK); writes nothing',
  'POST /interactions/draft': 'writes nothing: an AI proposal for a form; saving goes through the idempotent create routes',
};

type RouteInfo = { method: string; path: string; idempotent: boolean };

type Layer = {
  route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: unknown }> };
  handle?: { stack?: Layer[] };
};

const collectRoutes = (stack: Layer[]): RouteInfo[] =>
  stack.flatMap((layer) => {
    if (layer.route) {
      const idempotent = layer.route.stack.some((l) => typeof l.handle === 'function' && IDEMPOTENCY_MARKER in l.handle);
      return Object.keys(layer.route.methods).map((m) => ({ method: m.toUpperCase(), path: layer.route?.path ?? '', idempotent }));
    }
    return layer.handle?.stack ? collectRoutes(layer.handle.stack) : [];
  });

describe('every write route enforces Idempotency-Key', () => {
  it('walks the live router: each POST/PUT/PATCH/DELETE carries the idempotency middleware or is an explicit, reasoned exemption', () => {
    const routes = collectRoutes((app as unknown as { router: { stack: Layer[] } }).router.stack);
    const writes = routes.filter((r) => ['POST', 'PUT', 'PATCH', 'DELETE'].includes(r.method));
    expect(writes.length).toBeGreaterThan(30);

    const missing = writes.filter((r) => !r.idempotent && !(`${r.method} ${r.path}` in EXEMPT)).map((r) => `${r.method} ${r.path}`);
    expect(missing, `write routes without idempotency: ${missing.join(', ')}`).toEqual([]);

    // The exemption list must not rot: every entry is a real, non-idempotent route.
    const exemptNow = writes.filter((r) => !r.idempotent).map((r) => `${r.method} ${r.path}`);
    expect(exemptNow.sort()).toEqual(Object.keys(EXEMPT).sort());
  });
});

// ── Behaviour ──────────────────────────────────────────────────────────────

const createRequests = () => {
  const suffix = randomUUID().slice(0, 8);
  return {
    customer: { path: '/customers', body: { customerNo: `${TAG}-C-${suffix}`, type: 'INDIVIDUAL', fullName: 'Double Click', phone: uniqueTestPhone(), nationalId: uniqueTestTckn(), address: 'Test Mah. No:1, İstanbul', branchId: branch.id } },
    file: { path: '/files', body: { customerId: customer.id, branchId: branch.id, type: 'TEDAVI', currency: 'TRY', totalAmount: '250000' } },
    task: { path: '/tasks', body: { customerId: customer.id, fileId: file.id, type: 'OVERDUE_CALL', dueDate: today, ownerId: agent.id } },
    promise: {
      path: '/promises',
      body: { customerId: customer.id, fileId: file.id, interviewAt: today, promisedAt: today, amount: '50000', currency: 'TRY', channel: 'PHONE' },
    },
  };
};

const countFor = async (kind: 'customer' | 'file' | 'task' | 'promise'): Promise<number> => {
  switch (kind) {
    case 'customer':
      return prisma.customer.count({ where: { branchId: branch.id } });
    case 'file':
      return prisma.receivableFile.count({ where: { branchId: branch.id } });
    case 'task':
      return prisma.collectionTask.count({ where: { fileId: file.id } });
    case 'promise':
      return prisma.paymentPromise.count({ where: { customerId: customer.id } });
  }
};

describe('a double-click creates exactly one record', () => {
  it.each(['customer', 'file', 'task', 'promise'] as const)(
    '%s: 5 simultaneous identical requests with one key → one row; the rest replay it or are told to retry',
    async (kind) => {
      const { path, body } = createRequests()[kind];
      const key = `${TAG}-${kind}-${randomUUID()}`;
      const before = await countFor(kind);

      const results = await Promise.all(Array.from({ length: 5 }, () => call('POST', path, agent, body, key)));

      expect(await countFor(kind)).toBe(before + 1);
      const created = results.filter((r) => r.status === 201);
      const inProgress = results.filter((r) => r.status === 409);
      expect(created.length + inProgress.length, JSON.stringify(results.map((r) => [r.status, r.body]))).toBe(5);
      expect(created.length).toBeGreaterThanOrEqual(1);
      for (const r of inProgress) {
        expect(r.body.error?.code).toBe('IDEMPOTENCY_REQUEST_IN_PROGRESS');
        expect(Number(r.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
      }
      // Every 201 describes the same single row.
      expect(new Set(created.map((r) => r.body['id'])).size).toBe(1);

      // A later retry (the connection came back) replays the original.
      const retry = await call('POST', path, agent, body, key);
      expect(retry.status).toBe(201);
      expect(retry.headers.get('idempotent-replayed')).toBe('true');
      expect(retry.body['id']).toBe(created[0]?.body['id']);
      expect(await countFor(kind)).toBe(before + 1);
    },
  );
});

describe('key rules', () => {
  it('a write without a key is refused and does nothing', async () => {
    const { path, body } = createRequests().customer;
    const before = await countFor('customer');
    const res = await call('POST', path, agent, body);
    expect(res.status).toBe(422);
    expect(res.body.error?.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    expect(await countFor('customer')).toBe(before);
  });

  it('reusing a key for a different request is refused; another user cannot use my key', async () => {
    const key = `${TAG}-reuse-${randomUUID()}`;
    const first = createRequests().customer;
    expect((await call('POST', first.path, agent, first.body, key)).status).toBe(201);

    const second = createRequests().customer;
    const reused = await call('POST', second.path, agent, second.body, key);
    expect(reused.status).toBe(422);
    expect(reused.body.error?.code).toBe('IDEMPOTENCY_KEY_REUSED');

    const stolen = await call('POST', first.path, otherAgent, first.body, key);
    expect(stolen.status).toBe(403);
  });

  it('a failed request releases its key, so fixing the problem and retrying with the same key works', async () => {
    const key = `${TAG}-release-${randomUUID()}`;
    const { path, body } = createRequests().customer;

    const invalid = await call('POST', path, agent, { ...body, phone: '1' }, key); // fails validation
    expect(invalid.status).toBe(400);
    expect(await prisma.idempotencyRecord.count({ where: { key } })).toBe(0);

    // Same key, now a valid body: not "key reused" — the failed attempt left nothing behind.
    expect((await call('POST', path, agent, body, key)).status).toBe(201);
  });

  it('an expired record no longer binds its key', async () => {
    const key = `${TAG}-expired-${randomUUID()}`;
    await prisma.idempotencyRecord.create({
      data: {
        key,
        userId: agent.id,
        endpoint: '/customers',
        requestHash: 'stale',
        status: 'COMPLETED',
        responseCode: 201,
        responseBody: {},
        expiresAt: new Date(Date.now() - 1000),
      },
    });
    const { path, body } = createRequests().customer;
    expect((await call('POST', path, agent, body, key)).status).toBe(201);
  });

  it('while the original is still running, a duplicate gets 409 with Retry-After — never a second execution', async () => {
    const key = `${TAG}-inflight-${randomUUID()}`;
    const { path, body } = createRequests().customer;
    expect((await call('POST', path, agent, body, key)).status).toBe(201);
    // Put the record back to "in progress, lease live", as it is mid-request.
    await prisma.idempotencyRecord.update({
      where: { key },
      data: { status: 'IN_PROGRESS', lockedUntil: new Date(Date.now() + 60_000) },
    });
    const before = await countFor('customer');
    const dup = await call('POST', path, agent, body, key);
    expect(dup.status).toBe(409);
    expect(dup.body.error?.code).toBe('IDEMPOTENCY_REQUEST_IN_PROGRESS');
    expect(await countFor('customer')).toBe(before);
  });

  it('request hashes are keyed HMACs, not bare hashes of the body', async () => {
    const key = `${TAG}-hmac-${randomUUID()}`;
    const { path, body } = createRequests().customer;
    await call('POST', path, agent, body, key);
    const record = await prisma.idempotencyRecord.findUniqueOrThrow({ where: { key } });
    const { createHash } = await import('node:crypto');
    const bare = createHash('sha256').update(`POST:${path}:${JSON.stringify(body)}`).digest('hex');
    expect(record.requestHash).toMatch(/^[0-9a-f]{64}$/);
    expect(record.requestHash).not.toBe(bare);
  });
});

describe('responses carrying secrets', () => {
  it("create-user's temporary password is cached encrypted, yet a retry still returns it", async () => {
    const key = `${TAG}-sensitive-${randomUUID()}`;
    const body = { email: `${TAG.toLowerCase()}-created-${randomUUID().slice(0, 6)}@example.com`, fullName: 'Cached', role: 'ACCOUNTING' };
    const first = await call('POST', '/admin/users', admin, body, key);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const password = first.body['temporaryPassword'] as string;

    const record = await prisma.idempotencyRecord.findUniqueOrThrow({ where: { key } });
    expect(JSON.stringify(record.responseBody)).not.toContain(password);
    expect(record.responseBody).toHaveProperty('enc');

    const replay = await call('POST', '/admin/users', admin, body, key);
    expect(replay.status).toBe(201);
    expect(replay.body['temporaryPassword']).toBe(password);
    expect(await prisma.user.count({ where: { email: body.email } })).toBe(1);
  });
});

describe('idempotency-gc', () => {
  it('is scheduled nightly at 03:00 (§12.2)', async () => {
    const { SWEEP_SCHEDULE } = await import('../src/jobs/schedule.js');
    expect(SWEEP_SCHEDULE).toContainEqual({ name: 'idempotency-gc', pattern: '0 3 * * *' });
  });

  it('deletes every expired record — in batches — and keeps live ones', async () => {
    const { purgeExpiredIdempotencyRecords } = await import('../src/services/idempotency.service.js');
    const now = new Date();
    const mk = (suffix: string, expiresAt: Date) => ({
      key: `${TAG}-gc-${suffix}`,
      userId: agent.id,
      endpoint: '/x',
      requestHash: 'h',
      status: 'COMPLETED' as const,
      responseCode: 200,
      responseBody: {},
      expiresAt,
    });
    await prisma.idempotencyRecord.createMany({
      data: [
        ...Array.from({ length: 5 }, (_, i) => mk(`old-${i}`, new Date(now.getTime() - 60_000))),
        mk('live', new Date(now.getTime() + 60_000)),
      ],
    });

    const purged = await purgeExpiredIdempotencyRecords(now, 2); // batch of 2 → several rounds
    expect(purged).toBeGreaterThanOrEqual(5);
    expect(await prisma.idempotencyRecord.count({ where: { key: { startsWith: `${TAG}-gc-old` } } })).toBe(0);
    expect(await prisma.idempotencyRecord.count({ where: { key: `${TAG}-gc-live` } })).toBe(1);
    expect(await purgeExpiredIdempotencyRecords(now, 2)).toBe(0); // rerun is a no-op
  });
});
