import { createHmac, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';

import type { PrismaClient, Role as RoleType } from '@prisma/client';
import { Worker, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// Sprint 8 — outbound webhooks (§19), end to end: the SYSTEM_ADMIN
// subscription API through the real app, and delivery through the real
// webhook queue, a real BullMQ worker running the production processor
// (with the production failure/dead-letter wiring), and a mock subscriber.
// Live Postgres and Redis from packages/api/.env.
const envText = readFileSync(fileURLToPath(new URL('../.env', import.meta.url)), 'utf-8');
const envVar = (name: string): string => {
  // TEST_<NAME> (e.g. TEST_DATABASE_URL) overrides .env, to run against separate test infrastructure.
  const override = process.env[`TEST_${name}`];
  if (override) return override;
  const m = new RegExp(`^${name}="?(.*?)"?$`, 'm').exec(envText);
  if (!m?.[1]) throw new Error(`webhooks.test.ts requires ${name} in packages/api/.env`);
  return m[1];
};
process.env['DATABASE_URL'] = envVar('DATABASE_URL');
process.env['REDIS_URL'] = envVar('REDIS_URL');
// The mock subscriber is on 127.0.0.1 over plain http. Production refuses
// both (see the SSRF block below, which runs the strict policy explicitly).
process.env['WEBHOOK_ALLOW_LOCAL_TARGETS'] = 'true';

const TAG = `WH-${Date.now()}`;
const USER_AGENT = 'webhooks-test';
const TIMEOUT_MS = 1_500;

type Svc = typeof import('../src/webhooks/webhook.service.js');
type Queues = typeof import('../src/jobs/queues.js');
let prisma: PrismaClient;
let Role: typeof RoleType;
let svc: Svc;
let queues: Queues;
let signature: typeof import('../src/webhooks/signature.js');
let target: typeof import('../src/webhooks/target.js');
let decrypt: (s: string) => string;
let failureCount: () => Promise<number>;
let app: Server;
let baseUrl: string;
let worker: Worker<
  import('../src/jobs/queues.js').WebhookJob,
  import('../src/webhooks/webhook.service.js').DispatchResult | import('../src/webhooks/webhook.service.js').DeliverResult,
  import('../src/jobs/queues.js').WebhookJobName
>;
let workerConnection: Redis;
let closeAll: () => Promise<void>;

type Actor = { id: string; token: string };
let admin: Actor; // fresh step-up
let adminNoStepUp: Actor;
let accounting: Actor;
const userIds: string[] = [];
const subscriptionIds: string[] = [];
const extraJobIds: string[] = []; // dispatch jobs not keyed by a subscription

// ── The mock subscriber ─────────────────────────────────────────────────────
type Received = { path: string; headers: IncomingHttpHeaders; body: string };
let receiver: Server;
let receiverUrl: string;
let closedPortUrl: string;
const received: Received[] = [];
const flakyHits = new Map<string, number>();

const startReceiver = async (): Promise<void> => {
  receiver = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const path = req.url ?? '/';
      received.push({ path, headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
      if (path.startsWith('/ok')) {
        res.writeHead(200).end('thanks');
      } else if (path.startsWith('/fail')) {
        res.writeHead(503, { 'content-type': 'text/plain' }).end('down for\nmaintenance');
      } else if (path.startsWith('/flaky')) {
        const n = (flakyHits.get(path) ?? 0) + 1;
        flakyHits.set(path, n);
        res.writeHead(n === 1 ? 500 : 204).end(n === 1 ? 'boom' : undefined);
      } else if (path.startsWith('/redirect')) {
        res.writeHead(302, { location: `${receiverUrl}/ok-after-redirect` }).end();
      } else if (path.startsWith('/hang')) {
        // never answers
      } else {
        res.writeHead(404).end();
      }
    });
  });
  receiver.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => receiver.once('listening', resolve));
  receiverUrl = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}`;

  // A port that was just free: nothing listens there.
  const probe = createServer().listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => probe.once('listening', resolve));
  closedPortUrl = `http://127.0.0.1:${(probe.address() as AddressInfo).port}/gone`;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
};

const hitsOn = (path: string): Received[] => received.filter((r) => r.path === path);

// ── Helpers ─────────────────────────────────────────────────────────────────
type Json = Record<string, unknown> & { error?: { code: string } };
type Res = { status: number; body: Json };
const call = async (actor: Actor, method: 'GET' | 'POST', path: string, body?: unknown): Promise<Res> => {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'user-agent': USER_AGENT,
      authorization: `Bearer ${actor.token}`,
      ...(body !== undefined ? { 'content-type': 'application/json', 'idempotency-key': `${TAG}-${randomUUID()}` } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  const isJson = res.headers.get('content-type')?.includes('application/json') ?? false;
  return { status: res.status, body: (isJson && text ? JSON.parse(text) : {}) as Json };
};

const subscribe = async (url: string, events: string[]): Promise<{ id: string; secret: string }> => {
  const res = await call(admin, 'POST', '/admin/webhooks', { url, events });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const id = res.body['id'] as string;
  subscriptionIds.push(id);
  return { id, secret: res.body['secret'] as string };
};

const waitFor = async <T>(what: string, probe: () => Promise<T | null | undefined | false>, timeoutMs = 15_000): Promise<T> => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
};

const deliveries = (subscriptionId: string) =>
  prisma.webhookDelivery.findMany({ where: { subscriptionId }, orderBy: { attempt: 'asc' } });

const waitForAttempts = (subscriptionId: string, n: number) =>
  waitFor(`${n} delivery row(s) for ${subscriptionId}`, async () => {
    const rows = await deliveries(subscriptionId);
    return rows.length >= n ? rows : null;
  });

const deliverJobId = (subscriptionId: string, eventId: string) => `whs-${subscriptionId}-${eventId}`;

const waitForState = (jobId: string, state: string) =>
  waitFor(`job ${jobId} to be ${state}`, async () => {
    const job = await queues.webhookQueue.getJob(jobId);
    return job && (await job.getState()) === state ? job : null;
  });

// Skip BullMQ's 5-minute backoff: the retry is already scheduled as a
// delayed job; promote it to run now.
const promote = async (jobId: string): Promise<void> => {
  const job = await waitForState(jobId, 'delayed');
  await job.promote();
};

const newEvent = (type: 'CollectionPosted' | 'CollectionCancelled' = 'CollectionPosted') => {
  const collectionId = randomUUID();
  return svc.buildEnvelope(
    `${TAG.toLowerCase()}-${collectionId}`,
    type,
    { collectionId, fileId: randomUUID(), customerId: randomUUID(), amount: '1250.50', currency: 'TRY' },
    new Date(),
    `req-${collectionId}`,
  );
};

beforeAll(async () => {
  ({ prisma } = await import('../src/db.js'));
  ({ Role } = await import('@prisma/client'));
  svc = await import('../src/webhooks/webhook.service.js');
  queues = await import('../src/jobs/queues.js');
  signature = await import('../src/webhooks/signature.js');
  target = await import('../src/webhooks/target.js');
  ({ decrypt } = await import('../src/security/encryption.js'));
  const { webhookDeliveryFailuresTotal } = await import('../src/observability/metrics.js');
  failureCount = async () => (await webhookDeliveryFailuresTotal.get()).values[0]?.value ?? 0;
  const { attachFailureHandling } = await import('../src/jobs/failures.js');
  const { createApp } = await import('../src/app.js');
  const { redis } = await import('../src/redis.js');
  const { signAccessToken } = await import('../src/security/jwt.js');
  const { closeEmitter } = await import('../src/realtime/emitter.js');

  const resetRateLimits = async () => {
    const keys = await redis.keys('rl:*');
    if (keys.length > 0) await redis.del(...keys);
  };
  await resetRateLimits();

  await startReceiver();
  app = createApp().listen(0);
  await new Promise<void>((resolve) => app.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;

  // Exactly what worker.ts runs: the production processor, and the
  // production failure handling (retry counting, dead-lettering).
  workerConnection = new Redis(envVar('REDIS_URL'), { maxRetriesPerRequest: null });
  worker = new Worker('webhook', svc.createWebhookProcessor({ allowLocalTargets: true, timeoutMs: TIMEOUT_MS, now: () => new Date() }), {
    connection: workerConnection,
    concurrency: 5,
  });
  attachFailureHandling(worker, queues.deadLetterQueue);

  const makeActor = async (role: RoleType, name: string, stepUp: boolean): Promise<Actor> => {
    const user = await prisma.user.create({
      data: { email: `${TAG.toLowerCase()}-${name}@example.com`, passwordHash: 'x', fullName: `${TAG} ${name}`, role },
    });
    userIds.push(user.id);
    const now = new Date();
    const session = await prisma.session.create({
      data: {
        userId: user.id,
        refreshTokenHash: `${TAG}-${name}-${randomUUID()}`,
        familyId: randomUUID(),
        expiresAt: new Date(now.getTime() + 3_600_000),
        mfaAt: now,
        ...(stepUp ? { stepUpAt: now } : {}),
      },
    });
    return { id: user.id, token: await signAccessToken({ sub: user.id, role, branchId: null, sessionId: session.id, mfa: true }) };
  };
  admin = await makeActor(Role.SYSTEM_ADMIN, 'admin', true);
  adminNoStepUp = await makeActor(Role.SYSTEM_ADMIN, 'admin-nostepup', false);
  accounting = await makeActor(Role.ACCOUNTING, 'accounting', true);

  closeAll = async () => {
    await workerConnection.quit();
    await new Promise<void>((resolve) => app.close(() => resolve()));
    receiver.closeAllConnections();
    await new Promise<void>((resolve) => receiver.close(() => resolve()));
    await resetRateLimits();
    await closeEmitter();
    await redis.quit();
  };
}, 60_000);

beforeEach(() => {
  received.length = 0;
});

// Every event fans out to every active subscriber of its type, so a test's
// failing or hanging subscriber would otherwise receive the next test's
// events too. Switch them all off between tests (pending retries are then
// skipped — the behaviour tested below).
// Matched by target as well as by recorded id: a subscription created by a
// request the test expected to be refused (e.g. under a mutated RBAC rule)
// was never recorded, and must not outlive the run.
const ownSubscriptions = () => ({
  OR: [{ id: { in: subscriptionIds } }, { url: { startsWith: `${receiverUrl}/` } }, { url: closedPortUrl }],
});

afterEach(async () => {
  await prisma.webhookSubscription.updateMany({ where: ownSubscriptions(), data: { isActive: false } });
});

afterAll(async () => {
  // If setup failed part-way, there is nothing of ours to clean beyond this.
  if (!worker) return;
  await worker.close(); // first: an active job cannot be removed
  for (const { id } of await prisma.webhookSubscription.findMany({ where: ownSubscriptions(), select: { id: true } })) {
    if (!subscriptionIds.includes(id)) subscriptionIds.push(id);
  }
  const jobs = await queues.webhookQueue.getJobs(['completed', 'failed', 'delayed', 'waiting', 'active']);
  for (const job of jobs) {
    if (job.id && subscriptionIds.some((id) => job.id?.includes(id))) await job.remove();
    else if (job.id && (job.id.startsWith(`whd-${TAG.toLowerCase()}`) || extraJobIds.includes(job.id))) await job.remove();
  }
  for (const job of await queues.deadLetterQueue.getJobs(['waiting', 'completed', 'failed'])) {
    if (subscriptionIds.some((id) => job.id?.includes(id))) await job.remove();
  }
  await queues.webhookQueue.close();
  await queues.deadLetterQueue.close();
  await prisma.webhookDelivery.deleteMany({ where: { subscriptionId: { in: subscriptionIds } } });
  await prisma.webhookSubscription.deleteMany({ where: { id: { in: subscriptionIds } } });
  await prisma.idempotencyRecord.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.session.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await closeAll();
  await prisma.$disconnect();
}, 60_000);

// ══════════ Subscription API ══════════
describe('SYSTEM_ADMIN subscription API', () => {
  it('create: 201 with the signing secret exactly once; stored encrypted; audited without secret or query string', async () => {
    const res = await call(admin, 'POST', '/admin/webhooks', { url: `${receiverUrl}/ok-create?token=abc123`, events: ['CollectionPosted'] });
    expect(res.status).toBe(201);
    const id = res.body['id'] as string;
    subscriptionIds.push(id);
    const secret = res.body['secret'] as string;
    expect(secret).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/);
    expect(res.body).toMatchObject({ events: ['CollectionPosted'], isActive: true });

    const row = await prisma.webhookSubscription.findUniqueOrThrow({ where: { id } });
    expect(row.secret).not.toContain(secret.slice(6));
    expect(decrypt(row.secret)).toBe(secret);

    const audit = await prisma.auditLog.findMany({ where: { action: 'webhook.create', entityId: id } });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ userId: admin.id, userAgent: USER_AGENT });
    expect(audit[0]?.requestId).toBeTruthy();
    const auditJson = JSON.stringify(audit[0], (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v));
    expect(auditJson).not.toContain(secret.slice(6));
    expect(auditJson).not.toContain('abc123');

    const list = await call(admin, 'GET', '/admin/webhooks');
    expect(list.status).toBe(200);
    const items = list.body['items'] as Array<Record<string, unknown>>;
    const listed = items.find((i) => i['id'] === id);
    expect(listed).toBeDefined();
    expect(Object.keys(listed ?? {})).not.toContain('secret');
    expect(JSON.stringify(list.body)).not.toContain(secret.slice(6));
  });

  it('only SYSTEM_ADMIN, and creating needs a fresh step-up', async () => {
    const body = { url: `${receiverUrl}/ok`, events: ['CollectionPosted'] };
    const noStepUp = await call(adminNoStepUp, 'POST', '/admin/webhooks', body);
    expect(noStepUp.status).toBe(403);
    expect(noStepUp.body.error?.code).toBe('STEP_UP_REQUIRED');
    expect((await call(accounting, 'POST', '/admin/webhooks', body)).status).toBe(403);
    expect((await call(accounting, 'GET', '/admin/webhooks')).status).toBe(403);
    // Listing does not need step-up.
    expect((await call(adminNoStepUp, 'GET', '/admin/webhooks')).status).toBe(200);
  });

  it.each([
    ['no events', { url: 'https://hooks.example.com/x', events: [] }],
    ['unknown event', { url: 'https://hooks.example.com/x', events: ['PlanActivated'] }],
    ['repeated event', { url: 'https://hooks.example.com/x', events: ['CollectionPosted', 'CollectionPosted'] }],
    ['not http(s)', { url: 'ftp://hooks.example.com/x', events: ['CollectionPosted'] }],
    ['credentials in URL', { url: 'https://user:pw@hooks.example.com/x', events: ['CollectionPosted'] }],
    ['not a URL', { url: 'hooks', events: ['CollectionPosted'] }],
  ])('rejects %s (400)', async (_label, body) => {
    const res = await call(admin, 'POST', '/admin/webhooks', body);
    expect(res.status).toBe(400);
  });

  it('with the production policy, private / loopback / metadata / internal targets are refused at creation', async () => {
    const strict = { allowLocalTargets: false };
    const actor = { userId: admin.id, role: Role.SYSTEM_ADMIN, branchId: null, sessionId: randomUUID() } as unknown as Parameters<Svc['createWebhookSubscription']>[0];
    for (const url of [
      'http://hooks.example.com/x', // plain http
      'https://127.0.0.1/x',
      'https://169.254.169.254/latest/meta-data/',
      'https://10.0.0.5/x',
      'https://[::1]/x',
      'https://[::ffff:127.0.0.1]/x',
      'https://localhost/x',
      'https://redis.internal/x',
    ]) {
      await expect(
        svc.createWebhookSubscription(actor, { url, events: ['CollectionPosted'] }, strict, undefined, { ip: null, userAgent: null }),
        url,
      ).rejects.toMatchObject({ code: 'WEBHOOK_URL_NOT_ALLOWED' });
    }
  });

  it('disable: audited with the reason; a second disable changes nothing; 404 for an unknown id; admin only', async () => {
    const { id } = await subscribe(`${receiverUrl}/ok-disable`, ['CollectionPosted']);
    expect((await call(accounting, 'POST', `/admin/webhooks/${id}/disable`, { reason: 'not mine' })).status).toBe(403);

    const first = await call(admin, 'POST', `/admin/webhooks/${id}/disable`, { reason: 'Partner decommissioned the endpoint' });
    expect(first.status).toBe(200);
    expect(first.body['isActive']).toBe(false);
    const second = await call(admin, 'POST', `/admin/webhooks/${id}/disable`, { reason: 'again' });
    expect(second.status).toBe(200);

    const audit = await prisma.auditLog.findMany({ where: { action: 'webhook.disable', entityId: id } });
    expect(audit).toHaveLength(1);
    expect(audit[0]?.note).toBe('Partner decommissioned the endpoint');
    expect((await prisma.webhookSubscription.findUniqueOrThrow({ where: { id } })).isActive).toBe(false);

    expect((await call(admin, 'POST', `/admin/webhooks/${randomUUID()}/disable`, { reason: 'nope' })).status).toBe(404);
  });
});

// ══════════ Delivery ══════════
describe('delivery through the webhook queue', () => {
  it('signs with HMAC-SHA256(secret, timestamp + body), delivers the payload, only to active subscribers of that event, once', async () => {
    const posted = await subscribe(`${receiverUrl}/ok-posted`, ['CollectionPosted']);
    const cancelledOnly = await subscribe(`${receiverUrl}/ok-cancelled`, ['CollectionCancelled']);
    const disabled = await subscribe(`${receiverUrl}/ok-disabled`, ['CollectionPosted']);
    await call(admin, 'POST', `/admin/webhooks/${disabled.id}/disable`, { reason: 'test: disabled subscriber' });

    const envelope = newEvent();
    const before = Date.now();
    await svc.enqueueWebhookEvent(envelope);
    await svc.enqueueWebhookEvent(envelope); // replayed event: same jobId, dropped

    const [hit] = await waitFor('the delivery', async () => (hitsOn('/ok-posted').length ? hitsOn('/ok-posted') : null));
    const ts = hit?.headers['x-timestamp'] as string;
    const body = hit?.body as string;

    // Computed here independently of the code under test.
    const expected = `sha256=${createHmac('sha256', posted.secret).update(ts + body).digest('hex')}`;
    expect(hit?.headers['x-signature']).toBe(expected);
    expect(Number(ts) * 1000).toBeGreaterThanOrEqual(Math.floor(before / 1000) * 1000);
    expect(Number(ts) * 1000).toBeLessThanOrEqual(Date.now());

    // The payload is the envelope, byte for byte what was signed.
    expect(JSON.parse(body)).toEqual(envelope);
    expect(hit?.headers['content-type']).toBe('application/json');
    expect(hit?.headers['x-webhook-id']).toBe(envelope.id);
    expect(hit?.headers['x-webhook-event']).toBe('CollectionPosted');
    expect(hit?.headers['x-request-id']).toBe(envelope.requestId);

    // The documented receiver-side check accepts it; tampering, a stale
    // timestamp (replay), or the wrong secret do not.
    const verify = (over: Partial<Parameters<typeof signature.verifyWebhookSignature>[0]>) =>
      signature.verifyWebhookSignature({
        secret: posted.secret,
        timestampHeader: ts,
        signatureHeader: hit?.headers['x-signature'] as string,
        body,
        now: new Date(),
        ...over,
      });
    expect(verify({})).toEqual({ valid: true });
    expect(verify({ body: body.replace('1250.50', '9250.50') })).toEqual({ valid: false, reason: 'SIGNATURE_MISMATCH' });
    expect(verify({ secret: cancelledOnly.secret })).toEqual({ valid: false, reason: 'SIGNATURE_MISMATCH' });
    expect(verify({ now: new Date(Number(ts) * 1000 + 301_000) })).toEqual({ valid: false, reason: 'TIMESTAMP_OUT_OF_TOLERANCE' });
    expect(verify({ timestampHeader: String(Number(ts) + 1) })).toEqual({ valid: false, reason: 'SIGNATURE_MISMATCH' });

    const [row, ...more] = await waitForAttempts(posted.id, 1);
    expect(more).toHaveLength(0);
    expect(row).toMatchObject({ eventId: envelope.id, eventType: 'CollectionPosted', attempt: 1, statusCode: 200, error: null });
    expect(row?.deliveredAt).toBeInstanceOf(Date);
    expect(row?.payload).toEqual(envelope);

    await waitForState(deliverJobId(posted.id, envelope.id), 'completed');
    await new Promise((r) => setTimeout(r, 500));
    expect(hitsOn('/ok-posted')).toHaveLength(1);
    expect(hitsOn('/ok-cancelled')).toHaveLength(0);
    expect(hitsOn('/ok-disabled')).toHaveLength(0);
    expect(await deliveries(cancelledOnly.id)).toHaveLength(0);
    expect(await deliveries(disabled.id)).toHaveLength(0);
  }, 30_000);

  it('a failing endpoint: every attempt logged with its status code and error, 3 attempts on a 5-minute exponential backoff, then dead-lettered', async () => {
    const sub = await subscribe(`${receiverUrl}/fail`, ['CollectionPosted']);
    const envelope = newEvent();
    const jobId = deliverJobId(sub.id, envelope.id);
    const failuresBefore = await failureCount();
    await svc.enqueueWebhookEvent(envelope);

    const [first] = await waitForAttempts(sub.id, 1);
    expect(first).toMatchObject({ attempt: 1, statusCode: 503, error: 'HTTP 503: down for maintenance', deliveredAt: null });

    // Scheduled for retry, not retried immediately.
    const delayed = await waitForState(jobId, 'delayed');
    expect(delayed.opts).toMatchObject({ attempts: 3, backoff: { type: 'exponential', delay: 5 * 60 * 1000 } });
    expect(delayed.attemptsMade).toBe(1);

    await promote(jobId);
    await waitForAttempts(sub.id, 2);
    await promote(jobId);
    const rows = await waitForAttempts(sub.id, 3);
    expect(rows.map((r) => [r.attempt, r.statusCode, r.deliveredAt])).toEqual([
      [1, 503, null],
      [2, 503, null],
      [3, 503, null],
    ]);
    expect(rows.every((r) => r.eventId === envelope.id)).toBe(true);

    const failed = await waitForState(jobId, 'failed');
    expect(failed.attemptsMade).toBe(3);
    const dead = await waitFor('the dead-letter entry', () => queues.deadLetterQueue.getJob(`dlq-webhook-${jobId}`));
    expect(dead.data).toMatchObject({ queue: 'webhook', name: 'deliver', jobId, attemptsMade: 3 });
    expect(dead.data.failedReason).toContain('HTTP 503');
    expect((await failureCount()) - failuresBefore).toBe(3);
    expect(hitsOn('/fail')).toHaveLength(3);
  }, 30_000);

  it('recovers: a 500 then a 2xx on the retry — two rows, the second delivered', async () => {
    const sub = await subscribe(`${receiverUrl}/flaky-${randomUUID()}`, ['CollectionPosted']);
    const envelope = newEvent();
    const jobId = deliverJobId(sub.id, envelope.id);
    await svc.enqueueWebhookEvent(envelope);

    await waitForAttempts(sub.id, 1);
    await promote(jobId);
    const rows = await waitForAttempts(sub.id, 2);
    expect(rows[0]).toMatchObject({ attempt: 1, statusCode: 500, error: 'HTTP 500: boom', deliveredAt: null });
    expect(rows[1]).toMatchObject({ attempt: 2, statusCode: 204, error: null });
    expect(rows[1]?.deliveredAt).toBeInstanceOf(Date);
    await waitForState(jobId, 'completed');

    // Each attempt is signed afresh with its own timestamp.
    const hits = received.filter((r) => r.path.startsWith('/flaky'));
    for (const h of hits) {
      expect(h.headers['x-signature']).toBe(`sha256=${createHmac('sha256', sub.secret).update(`${String(h.headers['x-timestamp'])}${h.body}`).digest('hex')}`);
    }
  }, 30_000);

  it('network failures have no status code: connection refused and timeout are recorded as errors', async () => {
    const refused = await subscribe(closedPortUrl, ['CollectionPosted']);
    const hanging = await subscribe(`${receiverUrl}/hang`, ['CollectionPosted']);
    await svc.enqueueWebhookEvent(newEvent());

    const [r] = await waitForAttempts(refused.id, 1);
    expect(r).toMatchObject({ attempt: 1, statusCode: null, deliveredAt: null });
    expect(r?.error).toMatch(/^ECONNREFUSED/);

    const [h] = await waitForAttempts(hanging.id, 1);
    expect(h).toMatchObject({ attempt: 1, statusCode: null, deliveredAt: null });
    expect(h?.error).toContain(`timed out after ${TIMEOUT_MS} ms`);
  }, 30_000);

  it('a redirect is a failed delivery, never followed', async () => {
    const sub = await subscribe(`${receiverUrl}/redirect`, ['CollectionPosted']);
    await svc.enqueueWebhookEvent(newEvent());
    const [row] = await waitForAttempts(sub.id, 1);
    expect(row).toMatchObject({ statusCode: 302, deliveredAt: null });
    await new Promise((r) => setTimeout(r, 300));
    expect(hitsOn('/ok-after-redirect')).toHaveLength(0);
  }, 30_000);

  it('disabling a subscription stops its pending retries', async () => {
    const sub = await subscribe(`${receiverUrl}/fail-then-disabled`, ['CollectionPosted']);
    const envelope = newEvent();
    const jobId = deliverJobId(sub.id, envelope.id);
    await svc.enqueueWebhookEvent(envelope);
    await waitForAttempts(sub.id, 1);

    await call(admin, 'POST', `/admin/webhooks/${sub.id}/disable`, { reason: 'test: stop retries' });
    await promote(jobId);
    const done = await waitForState(jobId, 'completed');
    expect(done.returnvalue).toEqual({ outcome: 'skipped', reason: 'subscription disabled' });
    expect(await deliveries(sub.id)).toHaveLength(1);
    expect(hitsOn('/fail-then-disabled')).toHaveLength(1);
  }, 30_000);

  it('the domain-event fan-out: a cancelled collection reaches CollectionCancelled subscribers, without the free-text reason', async () => {
    const { registerFanoutHandlers } = await import('../src/events/fanout.js');
    const { events } = await import('../src/events/events.js');
    registerFanoutHandlers();
    const sub = await subscribe(`${receiverUrl}/ok-fanout`, ['CollectionCancelled']);
    const collectionId = randomUUID();
    events.emit({
      type: 'CollectionCancelled',
      payload: { collectionId, fileId: randomUUID(), customerId: randomUUID(), reason: 'Müşteri Ayşe Yılmaz itiraz etti' },
    });
    const [row] = await waitForAttempts(sub.id, 1);
    expect(row).toMatchObject({ eventId: `collection-cancelled-${collectionId}`, eventType: 'CollectionCancelled', statusCode: 200 });
    const [hit] = hitsOn('/ok-fanout');
    const sent = JSON.parse(hit?.body ?? '{}') as { data: Record<string, unknown> };
    expect(sent.data['collectionId']).toBe(collectionId);
    expect(Object.keys(sent.data)).not.toContain('reason');
    expect(hit?.body).not.toContain('Ayşe');
    extraJobIds.push(`whd-collection-cancelled-${collectionId}`);
  }, 30_000);
});

// ══════════ SSRF — the production policy ══════════
describe('SSRF guard (production policy: allowLocalTargets=false)', () => {
  const strict = { allowLocalTargets: false, timeoutMs: TIMEOUT_MS };

  it('classifies addresses', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.17.0.2', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', '::', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:a9fe:a9fe', '64:ff9b::a00:1', 'not-an-ip']) {
      expect(target.isBlockedAddress(ip), ip).toBe(true);
    }
    for (const ip of ['1.1.1.1', '93.184.216.34', '2606:4700:4700::1111', '::ffff:1.1.1.1']) {
      expect(target.isBlockedAddress(ip), ip).toBe(false);
    }
  });

  it('refuses before connecting: the mock subscriber on 127.0.0.1 receives nothing', async () => {
    const port = (receiver.address() as AddressInfo).port;
    for (const url of [`https://127.0.0.1:${port}/ok-ssrf`, `http://127.0.0.1:${port}/ok-ssrf`, `https://localhost:${port}/ok-ssrf`]) {
      const result = await target.postWebhook(url, {}, '{}', strict);
      expect(result, url).toMatchObject({ ok: false, statusCode: null });
      expect(result.ok ? '' : result.error, url).toMatch(/^WEBHOOK_TARGET_BLOCKED/);
    }
    expect(hitsOn('/ok-ssrf')).toHaveLength(0);
  });

  it('a host NAME that resolves to a private address is refused at DNS time (the socket lookup, not a pre-check)', async () => {
    // "localhost." (trailing dot) passes the static name check but resolves
    // to 127.0.0.1 — only the guarded lookup can stop it.
    const port = (receiver.address() as AddressInfo).port;
    const url = `https://localhost.:${port}/ok-ssrf`;
    expect(() => target.assertTargetAllowed(url, strict)).not.toThrow();
    const result = await target.postWebhook(url, {}, '{}', strict);
    expect(result.ok ? '' : result.error).toMatch(/^WEBHOOK_TARGET_BLOCKED: localhost\. resolves to a private or reserved address/);
    expect(hitsOn('/ok-ssrf')).toHaveLength(0);
  });

  it('a stored subscription that is (or became) internal is recorded as a failed, blocked attempt', async () => {
    const sub = await subscribe(`${receiverUrl}/ok-ssrf`, ['CollectionPosted']);
    const processor = svc.createWebhookProcessor({ ...strict, now: () => new Date() });
    const job = { name: 'deliver', attemptsMade: 0, data: { subscriptionId: sub.id, envelope: newEvent() } } as unknown as Job<
      import('../src/jobs/queues.js').WebhookJob,
      unknown,
      import('../src/jobs/queues.js').WebhookJobName
    >;
    await expect(processor(job)).rejects.toThrow(/WEBHOOK_TARGET_BLOCKED/);
    const [row] = await deliveries(sub.id);
    expect(row).toMatchObject({ attempt: 1, statusCode: null, deliveredAt: null });
    expect(row?.error).toMatch(/^WEBHOOK_TARGET_BLOCKED: Webhook URL must use https/);
    expect(hitsOn('/ok-ssrf')).toHaveLength(0);
  });
});
