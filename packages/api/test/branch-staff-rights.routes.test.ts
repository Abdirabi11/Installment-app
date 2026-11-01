import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { CreateBucketCommand, S3Client } from '@aws-sdk/client-s3';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { uniqueTestPhone } from './support/identity.js';
import { createActiveFile, day, setupHarness, type Actor, type Harness, type Res } from './support/moneyHarness.js';

// Client confirmation (2026-10): COLLECTION_AGENT ("banko") and
// BRANCH_MANAGER may, within their §13.1 scope, create and cancel payment
// promises; create, edit, complete and cancel tasks; and upload documents.
// These tests pin that down through the real routes so a future change
// cannot silently take it away — and pin down the scope edge too:
//   - another branch's customer or file is refused for both roles;
//   - a same-branch file assigned to someone else is the branch manager's
//     but not the agent's (an agent works only their own assigned records).
// Promise and task writes report an out-of-scope record as 404 (it is not
// found in the caller's scope); a document upload as 403 OUT_OF_SCOPE
// (assertFileInScope). Both are asserted as they are today.
//
// Documents need S3 (MinIO at S3_ENDPOINT from packages/api/.env), as in
// documents.routes.test.ts.
const envText = readFileSync(fileURLToPath(new URL('../.env', import.meta.url)), 'utf-8');
const envVar = (name: string): string => {
  const override = process.env[`TEST_${name}`];
  if (override) return override;
  const m = new RegExp(`^${name}="?(.*?)"?$`, 'm').exec(envText);
  if (!m?.[1]) throw new Error(`branch-staff-rights.routes.test.ts requires ${name} in packages/api/.env`);
  return m[1];
};
for (const name of ['S3_ENDPOINT', 'S3_REGION', 'S3_BUCKET', 'S3_ACCESS_KEY', 'S3_SECRET_KEY']) {
  process.env[name] = envVar(name);
}

let h: Harness;
let staff: Array<[string, Actor]>;
// Outside both roles' scope: another branch's customer and file.
let otherBranch: { id: string };
let foreignCustomer: { id: string };
let foreignFile: { id: string };
// Same branch, assigned to nobody: the manager's, not the agent's.
let unassignedCustomer: { id: string };
let unassignedFile: { id: string };

const PLAN = { planType: 'EQUAL' as const, count: 3, intervalType: 'MONTHLY' as const, firstDueDate: day(10) };

beforeAll(async () => {
  h = await setupHarness('STAFFRIGHTS');
  const bucket = envVar('S3_BUCKET');
  const s3 = new S3Client({
    endpoint: envVar('S3_ENDPOINT'),
    region: envVar('S3_REGION'),
    forcePathStyle: true,
    credentials: { accessKeyId: envVar('S3_ACCESS_KEY'), secretAccessKey: envVar('S3_SECRET_KEY') },
  });
  await s3.send(new CreateBucketCommand({ Bucket: bucket })).catch((err: { name?: string }) => {
    if (err.name !== 'BucketAlreadyOwnedByYou' && err.name !== 'BucketAlreadyExists') throw err;
  });

  staff = [
    ['COLLECTION_AGENT', h.agent],
    ['BRANCH_MANAGER', h.manager],
  ];

  otherBranch = await h.prisma.branch.create({ data: { code: `${h.tag}-O`, name: `${h.tag} Other` } });
  foreignCustomer = await h.prisma.customer.create({
    data: { customerNo: `${h.tag}-FC`, type: 'INDIVIDUAL', fullName: `${h.tag} Foreign`, phone: uniqueTestPhone(), branchId: otherBranch.id },
  });
  foreignFile = await h.prisma.receivableFile.create({
    data: { fileNo: `${h.tag}-FF`, customerId: foreignCustomer.id, branchId: otherBranch.id, type: 'TEDAVI', currency: 'TRY', totalAmount: '100.00', status: 'ACTIVE' },
  });
  unassignedCustomer = await h.prisma.customer.create({
    data: { customerNo: `${h.tag}-UC`, type: 'INDIVIDUAL', fullName: `${h.tag} Unassigned`, phone: uniqueTestPhone(), branchId: h.branch.id },
  });
  unassignedFile = await h.prisma.receivableFile.create({
    data: { fileNo: `${h.tag}-UF`, customerId: unassignedCustomer.id, branchId: h.branch.id, type: 'TEDAVI', currency: 'TRY', totalAmount: '100.00', status: 'ACTIVE' },
  });
}, 60_000);

beforeEach(async () => {
  await h.freshCustomer();
  await h.resetRateLimits();
});

afterAll(async () => {
  const fileIds = [foreignFile.id, unassignedFile.id];
  const customerIds = [foreignCustomer.id, unassignedCustomer.id];
  await h.prisma.collectionTask.deleteMany({ where: { fileId: { in: fileIds } } });
  await h.prisma.paymentPromise.deleteMany({ where: { customerId: { in: customerIds } } });
  await h.prisma.document.deleteMany({ where: { customerId: { in: customerIds } } });
  await h.prisma.receivableFile.deleteMany({ where: { id: { in: fileIds } } });
  await h.prisma.customer.deleteMany({ where: { id: { in: customerIds } } });
  await h.prisma.branch.delete({ where: { id: otherBranch.id } });
  // The harness's own customers' promises, tasks and documents.
  const own = (await h.prisma.customer.findMany({ where: { branchId: h.branch.id }, select: { id: true } })).map((c) => c.id);
  await h.prisma.collectionTask.deleteMany({ where: { customerId: { in: own } } });
  await h.prisma.paymentPromise.deleteMany({ where: { customerId: { in: own } } });
  await h.prisma.document.deleteMany({ where: { customerId: { in: own } } });
  await h.close();
}, 60_000);

const expectOk = (res: Res, status: number, label: string): void => {
  expect(res.status, `${label}: ${JSON.stringify(res.body)}`).toBe(status);
};

// ══════════ Payment promises (ödeme sözü) ══════════
// There is no "edit promise" endpoint: PATCH /promises/:id accepts only the
// one manual transition, PENDING → CANCELLED (updatePromiseSchema); the
// evaluator decides KEPT / BROKEN.
describe('payment promises — create and cancel', () => {
  const promise = (customerId: string, fileId?: string) => ({
    customerId,
    ...(fileId ? { fileId } : {}),
    interviewAt: day(0),
    promisedAt: day(7),
    amount: '150000',
    currency: 'TRY',
    channel: 'PHONE',
    note: 'Cuma günü ödeyeceğini söyledi',
  });

  it('both roles create a promise on a file in scope and cancel it', async () => {
    const file = await createActiveFile(h, '90000', PLAN);
    for (const [role, actor] of staff) {
      const created = await h.call(actor, 'POST', '/promises', promise(h.customer.id, file.fileId));
      expectOk(created, 201, `${role} create`);
      const id = created.body['id'] as string;
      expect(await h.prisma.paymentPromise.findUniqueOrThrow({ where: { id } })).toMatchObject({ ownerId: actor.id, status: 'PENDING' });

      const cancelled = await h.call(actor, 'PATCH', `/promises/${id}`, { status: 'CANCELLED', note: 'Hasta sözünü geri aldı' });
      expectOk(cancelled, 200, `${role} cancel`);
      expect((await h.prisma.paymentPromise.findUniqueOrThrow({ where: { id } })).status).toBe('CANCELLED');
    }
  });

  it('another branch’s customer is refused for both roles (404), and nothing is written', async () => {
    const existing = await h.prisma.paymentPromise.create({
      data: { customerId: foreignCustomer.id, fileId: foreignFile.id, promisedAt: new Date(), interviewAt: new Date(), amount: '100.00', currency: 'TRY', channel: 'PHONE', ownerId: h.gm.id },
    });
    for (const [role, actor] of staff) {
      expectOk(await h.call(actor, 'POST', '/promises', promise(foreignCustomer.id, foreignFile.id)), 404, `${role} create`);
      expectOk(await h.call(actor, 'PATCH', `/promises/${existing.id}`, { status: 'CANCELLED' }), 404, `${role} cancel`);
    }
    expect(await h.prisma.paymentPromise.count({ where: { customerId: foreignCustomer.id } })).toBe(1);
    expect((await h.prisma.paymentPromise.findUniqueOrThrow({ where: { id: existing.id } })).status).toBe('PENDING');
  });

  it('a same-branch customer assigned to someone else: the manager may, the agent may not', async () => {
    expectOk(await h.call(h.agent, 'POST', '/promises', promise(unassignedCustomer.id, unassignedFile.id)), 404, 'agent');
    expectOk(await h.call(h.manager, 'POST', '/promises', promise(unassignedCustomer.id, unassignedFile.id)), 201, 'manager');
  });
});

// ══════════ Tasks (görev) ══════════
describe('tasks — create, edit, complete, cancel', () => {
  const task = (fileId: string, customerId: string, ownerId: string) => ({
    customerId,
    fileId,
    type: 'OVERDUE_CALL',
    dueDate: day(2),
    ownerId,
    priority: 'NORMAL',
  });

  it('both roles create a task, edit its priority and owner, then complete one and cancel another', async () => {
    const file = await createActiveFile(h, '90000', PLAN);
    for (const [role, actor] of staff) {
      const toComplete = await h.call(actor, 'POST', '/tasks', task(file.fileId, h.customer.id, actor.id));
      expectOk(toComplete, 201, `${role} create`);
      const id = toComplete.body['id'] as string;

      // Edit: priority, and hand it to the other branch-staff member (both see this file).
      const other = actor === h.agent ? h.manager : h.agent;
      expectOk(await h.call(actor, 'PATCH', `/tasks/${id}`, { priority: 'URGENT', ownerId: other.id }), 200, `${role} edit`);
      expect(await h.prisma.collectionTask.findUniqueOrThrow({ where: { id } })).toMatchObject({ priority: 'URGENT', ownerId: other.id });

      expectOk(await h.call(actor, 'PATCH', `/tasks/${id}`, { status: 'IN_PROGRESS' }), 200, `${role} start`);
      expectOk(await h.call(actor, 'PATCH', `/tasks/${id}`, { status: 'DONE' }), 200, `${role} complete`);
      const done = await h.prisma.collectionTask.findUniqueOrThrow({ where: { id } });
      expect(done.status).toBe('DONE');
      expect(done.closedAt).not.toBeNull();

      const toCancel = await h.call(actor, 'POST', '/tasks', task(file.fileId, h.customer.id, actor.id));
      expectOk(toCancel, 201, `${role} create (2)`);
      const cancelId = toCancel.body['id'] as string;
      expectOk(await h.call(actor, 'PATCH', `/tasks/${cancelId}`, { status: 'CANCELLED' }), 200, `${role} cancel`);
      expect((await h.prisma.collectionTask.findUniqueOrThrow({ where: { id: cancelId } })).status).toBe('CANCELLED');
    }
  });

  it('another branch’s file is refused for both roles (404): no create, no edit', async () => {
    const existing = await h.prisma.collectionTask.create({
      data: { customerId: foreignCustomer.id, fileId: foreignFile.id, type: 'OTHER', dueDate: new Date(), ownerId: h.gm.id },
    });
    for (const [role, actor] of staff) {
      expectOk(await h.call(actor, 'POST', '/tasks', task(foreignFile.id, foreignCustomer.id, actor.id)), 404, `${role} create`);
      expectOk(await h.call(actor, 'PATCH', `/tasks/${existing.id}`, { status: 'DONE' }), 404, `${role} complete`);
      expectOk(await h.call(actor, 'PATCH', `/tasks/${existing.id}`, { priority: 'LOW' }), 404, `${role} edit`);
    }
    expect(await h.prisma.collectionTask.count({ where: { fileId: foreignFile.id } })).toBe(1);
    expect(await h.prisma.collectionTask.findUniqueOrThrow({ where: { id: existing.id } })).toMatchObject({ status: 'OPEN', priority: 'NORMAL' });
  });

  it('a same-branch file assigned to someone else: the manager may, the agent may not', async () => {
    expectOk(await h.call(h.agent, 'POST', '/tasks', task(unassignedFile.id, unassignedCustomer.id, h.agent.id)), 404, 'agent');
    expectOk(await h.call(h.manager, 'POST', '/tasks', task(unassignedFile.id, unassignedCustomer.id, h.manager.id)), 201, 'manager');
  });
});

// ══════════ Documents (belge yükleme) ══════════
describe('documents — upload', () => {
  const pdf = (): Buffer => Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(1_500, 0x20)]);
  const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

  const upload = async (actor: Actor, owner: string): Promise<Res> => {
    const body = pdf();
    const res = await fetch(`${h.baseUrl}/documents?${owner}&type=CONTRACT&fileName=sozlesme.pdf&sha256=${sha(body)}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${actor.token}`, 'content-type': 'application/pdf', 'idempotency-key': `${h.tag}-${randomUUID()}` },
      body,
    });
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : {}) as Res['body'] };
  };

  it('both roles upload a document to a file in scope, and to the customer itself', async () => {
    const file = await createActiveFile(h, '90000', PLAN);
    for (const [role, actor] of staff) {
      const onFile = await upload(actor, `fileId=${file.fileId}`);
      expectOk(onFile, 201, `${role} file`);
      expect(onFile.body).toMatchObject({ fileId: file.fileId, customerId: h.customer.id, uploadedById: actor.id });
      expectOk(await upload(actor, `customerId=${h.customer.id}`), 201, `${role} customer`);
    }
    expect(await h.prisma.document.count({ where: { customerId: h.customer.id } })).toBe(4);
  });

  it('another branch’s file or customer is refused for both roles (403 OUT_OF_SCOPE), and nothing is stored', async () => {
    for (const [role, actor] of staff) {
      for (const owner of [`fileId=${foreignFile.id}`, `customerId=${foreignCustomer.id}`]) {
        const res = await upload(actor, owner);
        expectOk(res, 403, `${role} ${owner}`);
        expect(res.body.error?.code).toBe('OUT_OF_SCOPE');
      }
    }
    expect(await h.prisma.document.count({ where: { customerId: foreignCustomer.id } })).toBe(0);
  });

  it('a same-branch file assigned to someone else: the manager may, the agent may not', async () => {
    const agentRes = await upload(h.agent, `fileId=${unassignedFile.id}`);
    expectOk(agentRes, 403, 'agent');
    expect(agentRes.body.error?.code).toBe('OUT_OF_SCOPE');
    expectOk(await upload(h.manager, `fileId=${unassignedFile.id}`), 201, 'manager');
  });
});
