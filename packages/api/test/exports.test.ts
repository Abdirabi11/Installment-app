import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';

import { CreateBucketCommand, DeleteObjectCommand, GetObjectCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';
import type { PrismaClient, Role as RoleType } from '@prisma/client';
import { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { uniqueTestPhone } from './support/identity.js';

// Sprint 7 — report exports end to end: POST /reports/exports (202 + jobId)
// → the real report-export job body (processExportJob) on a real BullMQ
// worker → file in MinIO → export:ready over Socket.IO to user:{id}.
// Live Postgres, Redis and MinIO (S3_ENDPOINT) from packages/api/.env.
const envText = readFileSync(fileURLToPath(new URL('../.env', import.meta.url)), 'utf-8');
const envVar = (name: string): string => {
  // TEST_<NAME> (e.g. TEST_DATABASE_URL) overrides .env, to run against separate test infrastructure.
  const override = process.env[`TEST_${name}`];
  if (override) return override;
  const m = new RegExp(`^${name}="?(.*?)"?$`, 'm').exec(envText);
  if (!m?.[1]) throw new Error(`exports.test.ts requires ${name} in packages/api/.env`);
  return m[1];
};
for (const name of ['DATABASE_URL', 'REDIS_URL', 'S3_ENDPOINT', 'S3_REGION', 'S3_BUCKET', 'S3_ACCESS_KEY', 'S3_SECRET_KEY']) {
  process.env[name] = envVar(name);
}

const TAG = `EXP-${Date.now()}`;
let prisma: PrismaClient;
let Role: typeof RoleType;
let server: Server;
let baseUrl: string;
let worker: Worker;
let closeAll: () => Promise<void>;
let resetRateLimits: () => Promise<void>;
let exportQueue: typeof import('../src/jobs/queues.js').exportQueue;
let getAgingReport: typeof import('../src/repositories/sql/reports.repository.js').getAgingReport;

type Actor = { id: string; token: string };
let branch: { id: string };
let agent: Actor;
let otherAgent: Actor;
let accounting: Actor;
let admin: Actor;
const jobIds: string[] = [];

const s3 = new S3Client({
  endpoint: envVar('S3_ENDPOINT'),
  region: envVar('S3_REGION'),
  forcePathStyle: true,
  credentials: { accessKeyId: envVar('S3_ACCESS_KEY'), secretAccessKey: envVar('S3_SECRET_KEY') },
});
const bucket = envVar('S3_BUCKET');

type Res = { status: number; body: Record<string, unknown> & { error?: { code: string } } };
const call = async (actor: Actor, method: 'GET' | 'POST', path: string, body?: unknown): Promise<Res> => {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${actor.token}`,
      ...(body !== undefined ? { 'content-type': 'application/json', 'idempotency-key': `${TAG}-${randomUUID()}` } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  const isJson = res.headers.get('content-type')?.includes('application/json') ?? false;
  return { status: res.status, body: (isJson && text ? JSON.parse(text) : {}) as Res['body'] };
};

const requestExport = async (actor: Actor, body: Record<string, unknown>): Promise<string> => {
  const res = await call(actor, 'POST', '/reports/exports', body);
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  const jobId = res.body['jobId'] as string;
  jobIds.push(jobId);
  return jobId;
};

// ── Socket.IO over long-polling (no client library): connect as a user, then
// read packets until the named event arrives. Answers engine.io pings.
const openSocket = async (token: string): Promise<string> => {
  const open = await fetch(`${baseUrl}/socket.io/?EIO=4&transport=polling`);
  const sid = (JSON.parse((await open.text()).slice(1)) as { sid: string }).sid;
  const url = `${baseUrl}/socket.io/?EIO=4&transport=polling&sid=${sid}`;
  await fetch(url, { method: 'POST', body: `40${JSON.stringify({ token })}`, headers: { 'content-type': 'text/plain' } });
  expect((await (await fetch(url)).text()).startsWith('40')).toBe(true);
  return url;
};

const waitForEvent = async <T>(url: string, event: string, timeoutMs: number): Promise<T | null> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    let text: string;
    try {
      text = await (await fetch(url, { signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())) })).text();
    } catch {
      return null; // timed out with nothing more
    }
    for (const packet of text.split('\x1e')) {
      if (packet === '2') {
        await fetch(url, { method: 'POST', body: '3', headers: { 'content-type': 'text/plain' } });
      } else if (packet.startsWith('42')) {
        const [name, payload] = JSON.parse(packet.slice(2)) as [string, T];
        if (name === event) return payload;
      }
    }
  }
  return null;
};

type ExportReady = { jobId: string; reportType: string; format: string; downloadUrl: string };

const storedBytes = async (key: string): Promise<Buffer> => {
  const obj = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  return Buffer.from(await (obj.Body as { transformToByteArray: () => Promise<Uint8Array> }).transformToByteArray());
};

beforeAll(async () => {
  ({ prisma } = await import('../src/db.js'));
  ({ Role } = await import('@prisma/client'));
  ({ exportQueue } = await import('../src/jobs/queues.js'));
  ({ getAgingReport } = await import('../src/repositories/sql/reports.repository.js'));
  const { processExportJob } = await import('../src/exports/export.service.js');
  const { createApp } = await import('../src/app.js');
  const { initSocketServer } = await import('../src/realtime/socket.js');
  const { closeEmitter } = await import('../src/realtime/emitter.js');
  const { redis } = await import('../src/redis.js');
  const { signAccessToken } = await import('../src/security/jwt.js');

  resetRateLimits = async () => {
    const keys = await redis.keys('rl:*');
    if (keys.length > 0) await redis.del(...keys);
  };

  await s3.send(new CreateBucketCommand({ Bucket: bucket })).catch((err: { name?: string }) => {
    if (err.name !== 'BucketAlreadyOwnedByYou' && err.name !== 'BucketAlreadyExists') throw err;
  });

  server = createApp().listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const sockets = initSocketServer(server);
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  // The production job body on a real worker — exactly what worker.ts runs.
  const workerConnection = new Redis(envVar('REDIS_URL'), { maxRetriesPerRequest: null });
  worker = new Worker('report-export', processExportJob, { connection: workerConnection });

  branch = await prisma.branch.create({ data: { code: `${TAG}-B`, name: `${TAG} Branch` } });
  const makeActor = async (role: RoleType, name: string, branchId: string | null): Promise<Actor> => {
    const user = await prisma.user.create({
      data: { email: `${TAG.toLowerCase()}-${name}@example.com`, passwordHash: 'x', fullName: `${TAG} ${name}`, role, branchId },
    });
    const now = new Date();
    const session = await prisma.session.create({
      data: { userId: user.id, refreshTokenHash: `${TAG}-${name}-${randomUUID()}`, familyId: randomUUID(), expiresAt: new Date(now.getTime() + 3_600_000) },
    });
    return { id: user.id, token: await signAccessToken({ sub: user.id, role, branchId, sessionId: session.id }) };
  };
  agent = await makeActor(Role.COLLECTION_AGENT, 'agent', branch.id);
  otherAgent = await makeActor(Role.COLLECTION_AGENT, 'other', branch.id);
  accounting = await makeActor(Role.ACCOUNTING, 'accounting', null);
  admin = await makeActor(Role.SYSTEM_ADMIN, 'admin', null);

  // Report data: an overdue installment on the agent's file, so the aging
  // report has something to say for this branch.
  const customer = await prisma.customer.create({
    data: { customerNo: `${TAG}-C`, type: 'INDIVIDUAL', fullName: '=HYPERLINK("http://evil")', phone: uniqueTestPhone(), branchId: branch.id, assignedUserId: agent.id },
  });
  const file = await prisma.receivableFile.create({
    data: { fileNo: `${TAG}-F`, customerId: customer.id, branchId: branch.id, assignedUserId: agent.id, type: 'TEDAVI', currency: 'TRY', totalAmount: '500.00', status: 'ACTIVE' },
  });
  const plan = await prisma.installmentPlan.create({
    data: { fileId: file.id, version: 1, planType: 'EQUAL', intervalType: 'MONTHLY', installmentCount: 1, status: 'ACTIVE', activatedAt: new Date() },
  });
  await prisma.installment.create({
    data: { planId: plan.id, seq: 1, dueDate: new Date(Date.now() - 20 * 86_400_000), amount: '500.00', paidAmount: '0.00', status: 'OVERDUE' },
  });

  closeAll = async () => {
    await worker.close();
    await workerConnection.quit();
    await sockets.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await closeEmitter();
    await resetRateLimits();
    await redis.quit();
  };
}, 60_000);

beforeEach(async () => {
  await resetRateLimits();
});

afterAll(async () => {
  for (const id of jobIds) await (await exportQueue.getJob(id))?.remove();
  await exportQueue.close();
  for (const actor of [agent, otherAgent, accounting]) {
    const listed = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: `exports/${actor.id}/` }));
    for (const o of listed.Contents ?? []) await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: o.Key }));
  }
  const userIds = [agent.id, otherAgent.id, accounting.id, admin.id];
  const files = (await prisma.receivableFile.findMany({ where: { branchId: branch.id }, select: { id: true } })).map((f) => f.id);
  const plans = (await prisma.installmentPlan.findMany({ where: { fileId: { in: files } }, select: { id: true } })).map((p) => p.id);
  await prisma.installment.deleteMany({ where: { planId: { in: plans } } });
  await prisma.installmentPlan.deleteMany({ where: { id: { in: plans } } });
  await prisma.receivableFile.deleteMany({ where: { id: { in: files } } });
  await prisma.customer.deleteMany({ where: { branchId: branch.id } });
  await prisma.idempotencyRecord.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.session.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await prisma.branch.delete({ where: { id: branch.id } });
  await closeAll();
  await prisma.$disconnect();
}, 60_000);

describe('POST /reports/exports — queued, never generated in the request', () => {
  it('answers 202 with a job id at once; the queued job carries the caller’s own scope, not what they asked for', async () => {
    const started = Date.now();
    // An agent asking for another branch / another staff member's numbers…
    const jobId = await requestExport(agent, { reportType: 'AGING_REPORT', format: 'CSV', branchId: randomUUID(), staffId: randomUUID() });
    expect(Date.now() - started).toBeLessThan(2_000);

    const job = await exportQueue.getJob(jobId);
    expect(job?.name).toBe('generate');
    // … gets exactly their own branch and themselves (§13.1).
    expect(job?.data).toMatchObject({ reportType: 'AGING_REPORT', format: 'CSV', requestedById: agent.id, filters: { branchId: branch.id, staffId: agent.id } });
    expect(job?.opts.attempts).toBe(3);
  });

  it('a report that needs a date range is refused without one, and nothing is queued', async () => {
    const before = await exportQueue.getJobCounts();
    const res = await call(agent, 'POST', '/reports/exports', { reportType: 'COLLECTION_REPORT', format: 'CSV' });
    expect(res.status).toBe(422);
    expect(res.body.error?.code).toBe('DATE_RANGE_REQUIRED');
    const after = await exportQueue.getJobCounts();
    expect((after['waiting'] ?? 0) + (after['active'] ?? 0) + (after['completed'] ?? 0)).toBeLessThanOrEqual(
      (before['waiting'] ?? 0) + (before['active'] ?? 0) + (before['completed'] ?? 0),
    );
  });

  it('is limited to 10 per hour per user (§6.4) — the 11th gets 429', async () => {
    for (let i = 0; i < 10; i++) {
      const res = await call(otherAgent, 'POST', '/reports/exports', { reportType: 'COLLECTION_REPORT', format: 'CSV' });
      expect(res.status, `request ${i + 1}`).toBe(422); // counted, even though refused
    }
    const eleventh = await call(otherAgent, 'POST', '/reports/exports', { reportType: 'AGING_REPORT', format: 'CSV' });
    expect(eleventh.status).toBe(429);
  });

  it('SYSTEM_ADMIN cannot export financial reports', async () => {
    const res = await call(admin, 'POST', '/reports/exports', { reportType: 'AGING_REPORT', format: 'CSV' });
    expect(res.status).toBe(403);
  });
});

describe('the report-export worker', () => {
  it('CSV: generated from the same query as the live report, stored in MinIO, and pushed to the requester over Socket.IO', async () => {
    const mySocket = await openSocket(agent.token);
    const theirSocket = await openSocket(otherAgent.token);

    const jobId = await requestExport(agent, { reportType: 'AGING_REPORT', format: 'CSV' });
    const event = await waitForEvent<ExportReady>(mySocket, 'export:ready', 20_000);
    expect(event, 'export:ready never arrived').not.toBeNull();
    expect(event).toMatchObject({ jobId, reportType: 'AGING_REPORT', format: 'CSV' });

    // Stored under the job id, in the private bucket.
    const key = `exports/${agent.id}/${jobId}.csv`;
    const bytes = await storedBytes(key);
    expect(bytes.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf])); // UTF-8 BOM

    // The short-lived signed URL downloads exactly that file, under a
    // readable Turkish name rather than the job id.
    const download = await fetch(event?.downloadUrl as string);
    const disposition = download.headers.get('content-disposition') ?? '';
    expect(disposition).toContain('attachment');
    expect(decodeURIComponent(disposition.split("UTF-8''")[1] ?? '')).toMatch(/^Yaşlandırma Raporu \d{4}-\d{2}-\d{2}\.csv$/);
    const downloaded = Buffer.from(await download.arrayBuffer());
    expect(downloaded.equals(bytes)).toBe(true);

    // Same rows as the live report for the same scope — in Turkish, with
    // the branch's name, and the amount in lira (500,00), not kuruş (50000).
    const { istanbulDbDate } = await import('../src/services/localDate.util.js');
    const expected = await getAgingReport(istanbulDbDate(new Date()), branch.id);
    const lines = bytes.toString('utf8').replace(/^\uFEFF/, '').trimEnd().split('\r\n');
    expect(lines[0]).toBe('Şube;Gecikme Grubu;Dosya Sayısı;Taksit;Tutar (₺)');
    expect(lines.length - 1).toBe(expected.length);
    expect(lines).toContain(`${TAG} Branch;8–30 Gün;1;1;500,00`);
    expect(lines).toContain(`${TAG} Branch;Şube Toplamı;1;1;500,00`);

    // Nobody else heard about it.
    expect(await waitForEvent(theirSocket, 'export:ready', 1_500)).toBeNull();
    expect(await (await exportQueue.getJob(jobId))?.getState()).toBe('completed');
  }, 40_000);

  it('a collection report exported with a payment-method filter keeps it, as on screen', async () => {
    const dateTo = new Date().toISOString().slice(0, 10);
    const jobId = await requestExport(accounting, { reportType: 'COLLECTION_REPORT', format: 'CSV', dateFrom: '2026-01-01', dateTo, method: 'CASH' });
    expect((await exportQueue.getJob(jobId))?.data.filters).toMatchObject({ method: 'CASH' });
    // …and only there: other reports have no such filter.
    const aging = await requestExport(accounting, { reportType: 'AGING_REPORT', format: 'CSV', method: 'CASH' });
    expect((await exportQueue.getJob(aging))?.data.filters).not.toHaveProperty('method');
    // Both are real jobs: let them finish, so their export:ready events do
    // not reach a socket a later test opens for the same user.
    for (const id of [jobId, aging]) {
      const deadline = Date.now() + 20_000;
      while ((await (await exportQueue.getJob(id))?.getState()) !== 'completed' && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 200));
      }
      expect(await (await exportQueue.getJob(id))?.getState()).toBe('completed');
    }
  }, 45_000);

  it('the event goes to whoever asked — not to the staff member the report is about', async () => {
    const requesterSocket = await openSocket(accounting.token);
    const subjectSocket = await openSocket(otherAgent.token);
    const jobId = await requestExport(accounting, { reportType: 'AGING_REPORT', format: 'CSV', branchId: branch.id, staffId: otherAgent.id });
    expect((await exportQueue.getJob(jobId))?.data.filters).toMatchObject({ branchId: branch.id, staffId: otherAgent.id });

    expect((await waitForEvent<ExportReady>(requesterSocket, 'export:ready', 20_000))?.jobId).toBe(jobId);
    expect(await waitForEvent(subjectSocket, 'export:ready', 1_500)).toBeNull();
  }, 40_000);

  it.each([
    ['EXCEL', 'xlsx', [0x50, 0x4b, 0x03, 0x04]], // zip container
    ['PDF', 'pdf', [0x25, 0x50, 0x44, 0x46]], // %PDF
  ] as const)('%s export is a real %s file', async (format, ext, magic) => {
    const socket = await openSocket(agent.token);
    const jobId = await requestExport(agent, { reportType: 'AGING_REPORT', format });
    const event = await waitForEvent<ExportReady>(socket, 'export:ready', 20_000);
    expect(event?.jobId).toBe(jobId);
    const bytes = await storedBytes(`exports/${agent.id}/${jobId}.${ext}`);
    expect([...bytes.subarray(0, 4)]).toEqual(magic);
  }, 40_000);
});

describe('GET /reports/exports/:jobId', () => {
  it('a finished export returns a freshly signed, working URL; another agent may not see it; accounting may', async () => {
    const socket = await openSocket(agent.token);
    const jobId = await requestExport(agent, { reportType: 'CASH_FLOW', format: 'CSV' });
    expect(await waitForEvent<ExportReady>(socket, 'export:ready', 20_000)).not.toBeNull();

    const status = await call(agent, 'GET', `/reports/exports/${jobId}`);
    expect(status.status).toBe(200);
    expect(status.body['status']).toBe('completed');
    const res = await fetch(status.body['downloadUrl'] as string);
    expect(res.status).toBe(200);

    expect((await call(otherAgent, 'GET', `/reports/exports/${jobId}`)).status).toBe(403);
    expect((await call(accounting, 'GET', `/reports/exports/${jobId}`)).status).toBe(200);
  }, 40_000);
});

describe('CSV safety', () => {
  it('text that a spreadsheet would run as a formula is neutralised; numbers (even negative) are untouched', async () => {
    const { csvCell, buildCsv } = await import('../src/exports/renderers.js');
    expect(csvCell('=HYPERLINK("http://evil")')).toBe(`"'=HYPERLINK(""http://evil"")"`);
    expect(csvCell('+90555')).toBe(`'+90555`);
    expect(csvCell('@SUM(A1)')).toBe(`'@SUM(A1)`);
    expect(csvCell('-1500')).toBe('-1500');
    expect(csvCell(-1500)).toBe('-1500');
    expect(csvCell('-1500,50')).toBe('-1500,50');
    expect(csvCell('Ayşe; Yılmaz')).toBe('"Ayşe; Yılmaz"'); // ";" is the separator
    expect(csvCell('Ayşe, Yılmaz')).toBe('Ayşe, Yılmaz');
    expect(csvCell(null)).toBe('');
    // Through a whole report: a staff name that is a formula is neutralised,
    // a negative amount stays a number.
    const csv = buildCsv({
      reportType: 'STAFF_PERFORMANCE',
      title: 'Personel Performansı',
      meta: [],
      rows: [{ staffId: randomUUID(), staffName: '=cmd', branchId: null, assignedFileCount: 0, dueAmount: '-1000', collectedAmount: '0', kpi: null, interactionCount: 0, promisesTaken: 0, promisesKept: 0, promisesBroken: 0, recoveredFileCount: 0 }],
      lookups: { branchName: () => null, staffName: () => null },
    }).toString('utf8');
    expect(csv).toBe(
      `\uFEFFPersonel;Şube;Atanan Dosya;Vadesi Gelen Alacak (₺);Tahsil Edilen (₺);Tahsilat Oranı (%);Yapılan Görüşme;Alınan Ödeme Sözü;Tutulan Ödeme Sözü;Tutulmayan Ödeme Sözü;Gecikmeden Kurtarılan Dosya\r\n'=cmd;—;0;-10,00;0,00;;0;0;0;0;0\r\n`,
    );
  });
});
