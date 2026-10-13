import { createHash, randomUUID } from 'node:crypto';
import { request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { CreateBucketCommand, GetObjectCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';
import type { PrismaClient } from '@prisma/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { uniqueTestPhone } from './support/identity.js';

// Sprint 2 — §18 secure document upload, through the real app against live
// Postgres, Redis and S3 (MinIO at S3_ENDPOINT from packages/api/.env).
// Every rejection is checked at both ends: the HTTP answer, and that neither
// a Document row nor an object in the bucket was left behind.
const envText = readFileSync(fileURLToPath(new URL('../.env', import.meta.url)), 'utf-8');
const envVar = (name: string): string => {
  // TEST_<NAME> (e.g. TEST_DATABASE_URL) overrides .env, to run against separate test infrastructure.
  const override = process.env[`TEST_${name}`];
  if (override) return override;
  const m = new RegExp(`^${name}="?(.*?)"?$`, 'm').exec(envText);
  if (!m?.[1]) throw new Error(`documents.routes.test.ts requires ${name} in packages/api/.env`);
  return m[1];
};
for (const name of ['DATABASE_URL', 'S3_ENDPOINT', 'S3_REGION', 'S3_BUCKET', 'S3_ACCESS_KEY', 'S3_SECRET_KEY']) {
  process.env[name] = envVar(name);
}

const TAG = `DOCS-${Date.now()}`;
let prisma: PrismaClient;
let server: Server;
let port: number;
let closeAll: () => Promise<void>;
let MAX: number;
let objectStorage: typeof import('../src/files/s3.service.js').objectStorage;
let agent: { id: string; token: string };
let branch: { id: string };
let customer: { id: string };
let file: { id: string };
const s3 = new S3Client({
  endpoint: envVar('S3_ENDPOINT'),
  region: envVar('S3_REGION'),
  forcePathStyle: true,
  credentials: { accessKeyId: envVar('S3_ACCESS_KEY'), secretAccessKey: envVar('S3_SECRET_KEY') },
});
const bucket = envVar('S3_BUCKET');

// ── File fixtures ──────────────────────────────────────────────────────────
const pdf = (size = 2_000): Buffer => {
  const head = Buffer.from('%PDF-1.7\n');
  return Buffer.concat([head, Buffer.alloc(Math.max(0, size - head.length), 0x20)]);
};
const png = (): Buffer => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(500, 7)]);
const jpeg = (): Buffer => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(500, 9)]);
const exe = (): Buffer => Buffer.concat([Buffer.from('MZ'), Buffer.alloc(500, 0x90)]);
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

type Upload = { body: Buffer; fileName: string; contentType: string; sha256?: string; owner?: string; key?: string };
type Res = { status: number; body: Record<string, unknown> & { error?: { code: string } } };

const path = (u: Upload): string =>
  `/documents?${u.owner ?? `fileId=${file.id}`}&type=ID_CARD&fileName=${encodeURIComponent(u.fileName)}&sha256=${u.sha256 ?? sha(u.body)}`;

const upload = async (u: Upload): Promise<Res> => {
  const res = await fetch(`http://127.0.0.1:${port}${path(u)}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${agent.token}`,
      'content-type': u.contentType,
      'idempotency-key': u.key ?? `${TAG}-${randomUUID()}`,
    },
    body: u.body,
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : {}) as Res['body'] };
};

// For oversized bodies, a raw node:http request: keeps writing until the
// server answers (or closes), and reports the status it answered with.
const rawUpload = (u: Upload, opts: { chunked: boolean }): Promise<number> =>
  new Promise((resolve, reject) => {
    let answered: number | null = null;
    const req = httpRequest({
      host: '127.0.0.1',
      port,
      method: 'POST',
      path: path(u),
      headers: {
        authorization: `Bearer ${agent.token}`,
        'content-type': u.contentType,
        'idempotency-key': `${TAG}-${randomUUID()}`,
        ...(opts.chunked ? { 'transfer-encoding': 'chunked' } : { 'content-length': String(u.body.length) }),
      },
    });
    req.on('response', (res) => {
      answered = res.statusCode ?? 0;
      res.resume();
      res.on('end', () => resolve(answered as number));
    });
    req.on('error', (err) => (answered !== null ? resolve(answered) : reject(err)));
    const chunk = 256 * 1024;
    let offset = 0;
    const pump = (): void => {
      while (offset < u.body.length && answered === null) {
        const ok = req.write(u.body.subarray(offset, offset + chunk));
        offset += chunk;
        if (!ok) {
          req.once('drain', pump);
          return;
        }
      }
      if (answered === null) req.end();
    };
    pump();
  });

const storedObjects = async (): Promise<string[]> => {
  const listed = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: `${customer.id}/` }));
  return (listed.Contents ?? []).map((o) => o.Key ?? '');
};
const documentRows = () => prisma.document.count({ where: { customerId: customer.id } });

const expectNothingStored = async (rowsBefore: number, objectsBefore: number): Promise<void> => {
  expect(await documentRows()).toBe(rowsBefore);
  expect((await storedObjects()).length).toBe(objectsBefore);
};

beforeAll(async () => {
  ({ prisma } = await import('../src/db.js'));
  ({ objectStorage } = await import('../src/files/s3.service.js'));
  ({ DOCUMENT_MAX_BYTES: MAX } = await import('@alacak-takip/shared'));
  const { createApp } = await import('../src/app.js');
  const { redis } = await import('../src/redis.js');
  const { signAccessToken } = await import('../src/security/jwt.js');

  // What docker-compose's minio-init does for the real stack.
  await s3.send(new CreateBucketCommand({ Bucket: bucket })).catch((err: { name?: string }) => {
    if (err.name !== 'BucketAlreadyOwnedByYou' && err.name !== 'BucketAlreadyExists') throw err;
  });

  server = createApp().listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  port = (server.address() as AddressInfo).port;

  branch = await prisma.branch.create({ data: { code: `${TAG}-B`, name: `${TAG} Branch` } });
  const user = await prisma.user.create({
    data: { email: `${TAG.toLowerCase()}-agent@example.com`, passwordHash: 'x', fullName: `${TAG} agent`, role: 'COLLECTION_AGENT', branchId: branch.id },
  });
  const now = new Date();
  const session = await prisma.session.create({
    data: { userId: user.id, refreshTokenHash: `${TAG}-${randomUUID()}`, familyId: randomUUID(), expiresAt: new Date(now.getTime() + 3_600_000), mfaAt: now },
  });
  agent = { id: user.id, token: await signAccessToken({ sub: user.id, role: 'COLLECTION_AGENT', branchId: branch.id, sessionId: session.id, mfa: true }) };
  customer = await prisma.customer.create({
    data: { customerNo: `${TAG}-C`, type: 'INDIVIDUAL', fullName: `${TAG} Customer`, phone: uniqueTestPhone(), branchId: branch.id, assignedUserId: user.id },
  });
  file = await prisma.receivableFile.create({
    data: { fileNo: `${TAG}-F`, customerId: customer.id, branchId: branch.id, assignedUserId: user.id, type: 'TEDAVI', currency: 'TRY', totalAmount: '100.00', status: 'ACTIVE' },
  });

  closeAll = async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const keys = await redis.keys('rl:*');
    if (keys.length > 0) await redis.del(...keys);
    await redis.quit();
  };
}, 60_000);

beforeEach(async () => {
  const { redis } = await import('../src/redis.js');
  const keys = await redis.keys('rl:*');
  if (keys.length > 0) await redis.del(...keys);
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  for (const key of await storedObjects()) await objectStorage.remove(key);
  await prisma.documentAccess.deleteMany({ where: { userId: agent.id } });
  await prisma.document.deleteMany({ where: { customerId: customer.id } });
  await prisma.receivableFile.delete({ where: { id: file.id } });
  await prisma.customer.delete({ where: { id: customer.id } });
  await prisma.idempotencyRecord.deleteMany({ where: { userId: agent.id } });
  await prisma.session.deleteMany({ where: { userId: agent.id } });
  await prisma.user.delete({ where: { id: agent.id } });
  await prisma.branch.delete({ where: { id: branch.id } });
  await closeAll();
  await prisma.$disconnect();
}, 60_000);

describe('accepted uploads', () => {
  it.each([
    ['PDF', 'contract.pdf', 'application/pdf', pdf],
    ['JPEG', 'id-front.jpg', 'image/jpeg', jpeg],
    ['PNG', 'receipt.png', 'image/png', png],
  ] as const)('%s: stored byte-for-byte under a server-built key; row, hash and audit written', async (_label, fileName, contentType, make) => {
    const body = make();
    const res = await upload({ body, fileName, contentType });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ fileName, mimeType: contentType, sizeBytes: body.length, sha256: sha(body), customerId: customer.id, fileId: file.id });
    expect(res.body).not.toHaveProperty('storageKey');

    const row = await prisma.document.findUniqueOrThrow({ where: { id: res.body['id'] as string } });
    const ext = fileName.split('.').pop();
    expect(row.storageKey).toBe(`${customer.id}/${row.id}.${ext}`); // never the user's file name

    // What is in the bucket is exactly what was sent.
    const stored = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: row.storageKey }));
    const bytes = Buffer.from(await (stored.Body as { transformToByteArray: () => Promise<Uint8Array> }).transformToByteArray());
    expect(sha(bytes)).toBe(sha(body));
    expect(stored.ContentType).toBe(contentType);
    expect(stored.Metadata?.['sha256']).toBe(sha(body));

    expect(await prisma.auditLog.count({ where: { action: 'document.upload', entityId: row.id, userId: agent.id } })).toBe(1);
  });

  it('a file of exactly the maximum size is accepted', async () => {
    const res = await upload({ body: pdf(MAX), fileName: 'scan.pdf', contentType: 'application/pdf' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body['sizeBytes']).toBe(MAX);
  });

  it('a retried upload (same Idempotency-Key) stores one document, not two', async () => {
    const body = pdf(3_000);
    const key = `${TAG}-retry-${randomUUID()}`;
    const before = await documentRows();
    const first = await upload({ body, fileName: 'retry.pdf', contentType: 'application/pdf', key });
    const second = await upload({ body, fileName: 'retry.pdf', contentType: 'application/pdf', key });
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body['id']).toBe(first.body['id']);
    expect(await documentRows()).toBe(before + 1);
  });
});

describe('size cap — 413 Payload Too Large, nothing stored', () => {
  it('one byte over the limit, declared in Content-Length: refused before the body is read', async () => {
    const rows = await documentRows();
    const objects = (await storedObjects()).length;
    expect(await rawUpload({ body: pdf(MAX + 1), fileName: 'big.pdf', contentType: 'application/pdf' }, { chunked: false })).toBe(413);
    await expectNothingStored(rows, objects);
  });

  it('a chunked upload with no Content-Length is cut off as soon as it crosses the limit', async () => {
    const rows = await documentRows();
    const objects = (await storedObjects()).length;
    // Three times the cap: the server must stop long before the end.
    expect(await rawUpload({ body: pdf(MAX * 3), fileName: 'huge.pdf', contentType: 'application/pdf' }, { chunked: true })).toBe(413);
    await expectNothingStored(rows, objects);
  });
});

describe('type checks — 422, nothing stored', () => {
  const refused = async (u: Upload, code: string): Promise<void> => {
    const rows = await documentRows();
    const objects = (await storedObjects()).length;
    const res = await upload(u);
    expect(res.status, JSON.stringify(res.body)).toBe(422);
    expect(res.body.error?.code).toBe(code);
    await expectNothingStored(rows, objects);
  };

  it('a PNG renamed to .pdf (spoofed magic bytes) is refused', async () => {
    await refused({ body: png(), fileName: 'invoice.pdf', contentType: 'application/pdf' }, 'DOCUMENT_TYPE_MISMATCH');
  });

  it('an executable renamed to .pdf is refused', async () => {
    await refused({ body: exe(), fileName: 'contract.pdf', contentType: 'application/pdf' }, 'DOCUMENT_TYPE_MISMATCH');
  });

  it('a real PDF declared with the wrong Content-Type is refused', async () => {
    await refused({ body: pdf(), fileName: 'contract.pdf', contentType: 'image/png' }, 'DOCUMENT_TYPE_MISMATCH');
  });

  it('a JPEG uploaded as .png is refused', async () => {
    await refused({ body: jpeg(), fileName: 'photo.png', contentType: 'image/png' }, 'DOCUMENT_TYPE_MISMATCH');
  });

  it('extensions outside the allowlist are refused, whatever the bytes', async () => {
    await refused({ body: exe(), fileName: 'setup.exe', contentType: 'application/octet-stream' }, 'DOCUMENT_TYPE_NOT_ALLOWED');
    await refused({ body: pdf(), fileName: 'contract.docx', contentType: 'application/pdf' }, 'DOCUMENT_TYPE_NOT_ALLOWED');
    await refused({ body: pdf(), fileName: 'no-extension', contentType: 'application/pdf' }, 'DOCUMENT_TYPE_NOT_ALLOWED');
  });

  it('an empty file is refused', async () => {
    await refused({ body: Buffer.alloc(0), fileName: 'empty.pdf', contentType: 'application/pdf' }, 'DOCUMENT_EMPTY');
  });

  it('bytes that do not match the declared SHA-256 are refused', async () => {
    await refused({ body: pdf(), fileName: 'contract.pdf', contentType: 'application/pdf', sha256: 'a'.repeat(64) }, 'DOCUMENT_HASH_MISMATCH');
  });

  it('a file name with a path is refused by validation', async () => {
    const res = await upload({ body: pdf(), fileName: '../../etc/passwd.pdf', contentType: 'application/pdf' });
    expect(res.status).toBe(400);
  });
});

describe('storage and database stay consistent', () => {
  it('storage down: 503 and no Document row', async () => {
    vi.spyOn(objectStorage, 'put').mockRejectedValueOnce(new Error('connect ECONNREFUSED'));
    const rows = await documentRows();
    const res = await upload({ body: pdf(), fileName: 'while-down.pdf', contentType: 'application/pdf' });
    expect(res.status).toBe(503);
    expect(res.body.error?.code).toBe('STORAGE_UNAVAILABLE');
    expect(await documentRows()).toBe(rows);
  });

  it('database write fails after the upload: the stored object is removed again', async () => {
    const remove = vi.spyOn(objectStorage, 'remove');
    vi.spyOn(prisma, '$transaction').mockRejectedValueOnce(new Error('simulated database failure'));
    const rows = await documentRows();
    const objects = (await storedObjects()).length;
    const res = await upload({ body: pdf(), fileName: 'db-down.pdf', contentType: 'application/pdf' });
    expect(res.status).toBe(500);
    expect(remove).toHaveBeenCalledTimes(1);
    await expectNothingStored(rows, objects);
  });
});
