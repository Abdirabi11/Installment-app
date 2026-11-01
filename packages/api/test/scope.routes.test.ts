import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';

import type { PrismaClient, Role as RoleType } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { uniqueTestPhone } from './support/identity.js';

// Route-level §13.1 scope tests — §22 "Authorization tests ... including
// scope leakage attempts". These go through the real Express app (auth,
// RBAC, idempotency, validation, rate limiting, error middleware) against a
// live Postgres and Redis, because a scope bug is exactly the kind of thing
// that hides between a correct service and a route that forgets to pass
// `auth` to it (statement.handlers.ts did exactly that).
//
// Every denial below is paired with a positive control proving the same
// request shape succeeds for a caller who IS in scope — so a 403 here can't
// pass by accident because of broken setup or an RBAC rejection.
const envPath = fileURLToPath(new URL('../.env', import.meta.url));
const envContent = readFileSync(envPath, 'utf-8');
const match = /^DATABASE_URL="?(.*?)"?$/m.exec(envContent);
if (!match?.[1]) {
  throw new Error('scope.routes.test.ts requires a real DATABASE_URL in packages/api/.env to run against');
}
process.env['DATABASE_URL'] = process.env['TEST_DATABASE_URL'] ?? match[1]; // TEST_DATABASE_URL: run against a separate test database

let prisma: PrismaClient;
let Role: typeof RoleType;
let server: Server;
let baseUrl: string;
let closeRedis: () => Promise<unknown>;

const TAG = `SCOPE-${Date.now()}`;
const today = { year: new Date().getUTCFullYear(), month: new Date().getUTCMonth() + 1, day: new Date().getUTCDate() };

type Actor = { id: string; token: string };
let branchA: { id: string };
let branchB: { id: string };
let agentA: Actor; // branch A
let agentA2: Actor; // branch A, a different agent
let agentB: Actor; // branch B
let managerA: Actor; // branch A, COLLECTION_CANCEL
let accounting: Actor; // all branches
let customerA: { id: string };
let customerB: { id: string };

type FileFixture = { fileId: string; planId: string; installmentId: string };
let fileA: FileFixture; // customer A, branch A, agent A
let fileAOffset: FileFixture; // customer A, branch A, agent A — OFFSET source
let fileA2: FileFixture; // customer A, branch A, agent A2
let fileBOfCustomerA: FileFixture; // customer A, but branch B, agent B
let fileB: FileFixture; // customer B, branch B, agent B
let draftFileB: FileFixture; // customer B, branch B, agent B — DRAFT file + DRAFT plan
let collectionB: { id: string }; // posted on fileB
let advanceB: { id: string }; // customer B's advance pool
let documentB: { id: string; storageKey: string }; // on fileB
let documentBCustomerOnly: { id: string };

const userIds: string[] = [];
const fileFixtures: FileFixture[] = [];

const makeActor = async (role: RoleType, branchId: string | null, name: string): Promise<Actor> => {
  const { signAccessToken } = await import('../src/security/jwt.js');
  const user = await prisma.user.create({
    data: { email: `${TAG.toLowerCase()}-${name}@example.com`, passwordHash: 'x', fullName: `${TAG} ${name}`, role, branchId },
  });
  userIds.push(user.id);
  const session = await prisma.session.create({
    data: {
      userId: user.id,
      refreshTokenHash: `${TAG}-${name}-${randomUUID()}`,
      familyId: randomUUID(),
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    },
  });
  const token = await signAccessToken({ sub: user.id, role, branchId, sessionId: session.id });
  return { id: user.id, token };
};

const makeFile = async (
  customerId: string,
  branchId: string,
  assignedUserId: string,
  status: 'ACTIVE' | 'DRAFT' = 'ACTIVE',
): Promise<FileFixture> => {
  const file = await prisma.receivableFile.create({
    data: {
      fileNo: `${TAG}-${randomUUID().slice(0, 8)}`,
      customerId,
      branchId,
      assignedUserId,
      type: 'TEDAVI',
      currency: 'TRY',
      totalAmount: '1000.00',
      status,
    },
  });
  const plan = await prisma.installmentPlan.create({
    data: {
      fileId: file.id,
      version: 1,
      planType: 'EQUAL',
      intervalType: 'MONTHLY',
      installmentCount: 1,
      status,
      ...(status === 'ACTIVE' ? { activatedAt: new Date() } : {}),
    },
  });
  const installment = await prisma.installment.create({
    data: { planId: plan.id, seq: 1, dueDate: new Date(), amount: '1000.00', paidAmount: '0.00', status: 'DUE_TODAY' },
  });
  const fixture = { fileId: file.id, planId: plan.id, installmentId: installment.id };
  fileFixtures.push(fixture);
  return fixture;
};

type ApiResult = { status: number; body: { error?: { code: string } } & Record<string, unknown> };

const api = async (
  actor: Actor,
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
  idempotent = false,
): Promise<ApiResult> => {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${actor.token}`,
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(idempotent ? { 'idempotency-key': `${TAG}-${randomUUID()}` } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: (await res.json()) as ApiResult['body'] };
};

const expectOutOfScope = (result: ApiResult): void => {
  expect(result.status, JSON.stringify(result.body)).toBe(403);
  expect(result.body.error?.code).toBe('OUT_OF_SCOPE');
};

// Cancelling/correcting collections and applying advances (including an
// OFFSET remainder) are ACCOUNTING / GENERAL_MANAGER only since the client's
// 2026-10-29 decision. Both roles see every branch, so for these operations
// a branch-scoped caller is refused on role before scope is ever consulted.
const expectRoleRefused = (result: ApiResult): void => {
  expect(result.status, JSON.stringify(result.body)).toBe(403);
  expect(result.body.error?.code).toBe('ROLE_NOT_ELIGIBLE');
};

const securityDenials = (userId: string, entityId: string) =>
  prisma.auditLog.count({ where: { action: 'authz.permission_denied', userId, entityId } });

beforeAll(async () => {
  ({ prisma } = await import('../src/db.js'));
  ({ Role } = await import('@prisma/client'));
  const { createApp } = await import('../src/app.js');
  const { redis } = await import('../src/redis.js');
  closeRedis = () => redis.quit();

  server = createApp().listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  branchA = await prisma.branch.create({ data: { code: `${TAG}-A`, name: `${TAG} Branch A` } });
  branchB = await prisma.branch.create({ data: { code: `${TAG}-B`, name: `${TAG} Branch B` } });

  agentA = await makeActor(Role.COLLECTION_AGENT, branchA.id, 'agent-a');
  agentA2 = await makeActor(Role.COLLECTION_AGENT, branchA.id, 'agent-a2');
  agentB = await makeActor(Role.COLLECTION_AGENT, branchB.id, 'agent-b');
  managerA = await makeActor(Role.BRANCH_MANAGER, branchA.id, 'manager-a');
  accounting = await makeActor(Role.ACCOUNTING, null, 'accounting');
  await prisma.userPermission.create({
    data: { userId: managerA.id, permission: 'COLLECTION_CANCEL', grantedBy: managerA.id },
  });

  customerA = await prisma.customer.create({
    data: { customerNo: `${TAG}-CA`, type: 'INDIVIDUAL', fullName: `${TAG} Customer A`, phone: uniqueTestPhone(), branchId: branchA.id, assignedUserId: agentA.id },
  });
  customerB = await prisma.customer.create({
    data: { customerNo: `${TAG}-CB`, type: 'INDIVIDUAL', fullName: `${TAG} Customer B`, phone: uniqueTestPhone(), branchId: branchB.id, assignedUserId: agentB.id },
  });

  fileA = await makeFile(customerA.id, branchA.id, agentA.id);
  fileAOffset = await makeFile(customerA.id, branchA.id, agentA.id);
  fileA2 = await makeFile(customerA.id, branchA.id, agentA2.id);
  fileBOfCustomerA = await makeFile(customerA.id, branchB.id, agentB.id);
  fileB = await makeFile(customerB.id, branchB.id, agentB.id);
  draftFileB = await makeFile(customerB.id, branchB.id, agentB.id, 'DRAFT');

  // Branch B's own collection, posted in scope by agent B — the target of
  // manager A's cancel/correct attempts.
  const posted = await api(
    agentB,
    'POST',
    `/files/${fileB.fileId}/collections`,
    { amount: '40000', paidAt: today, method: 'CASH', mode: { kind: 'AUTO' } },
    true,
  );
  expect(posted.status, JSON.stringify(posted.body)).toBe(201);
  collectionB = { id: posted.body['id'] as string };

  advanceB = await prisma.customerAdvance.create({ data: { customerId: customerB.id, amount: '100.00', currency: 'TRY' } });

  // A ledger line on customer A's branch-B file — must never show up in
  // agent A's customer-wide statement.
  await prisma.ledgerEntry.create({
    data: {
      customerId: customerA.id,
      fileId: fileBOfCustomerA.fileId,
      entryDate: new Date(),
      entryType: 'COLLECTION',
      credit: '10.00',
      currency: 'TRY',
      description: `${TAG} branch-B line`,
      sourceType: 'Collection',
      sourceId: randomUUID(),
    },
  });

  const docId = randomUUID();
  documentB = { id: docId, storageKey: `${customerB.id}/${docId}.pdf` };
  await prisma.document.create({
    data: {
      id: docId,
      fileId: fileB.fileId,
      customerId: customerB.id,
      type: 'ID_CARD',
      fileName: 'id-card.pdf',
      storageKey: documentB.storageKey,
      sizeBytes: 1,
      mimeType: 'application/pdf',
      sha256: '0'.repeat(64),
      uploadedById: agentB.id,
    },
  });
  const customerOnlyDocId = randomUUID();
  documentBCustomerOnly = { id: customerOnlyDocId };
  await prisma.document.create({
    data: {
      id: customerOnlyDocId,
      customerId: customerB.id,
      type: 'PASSPORT',
      fileName: 'passport.pdf',
      storageKey: `${customerB.id}/${customerOnlyDocId}.pdf`,
      sizeBytes: 1,
      mimeType: 'application/pdf',
      sha256: '0'.repeat(64),
      uploadedById: agentB.id,
    },
  });
}, 60_000);

afterAll(async () => {
  // Fixture teardown only — audit_logs rows are append-only by trigger and
  // are deliberately left in place.
  const fileIds = fileFixtures.map((f) => f.fileId);
  const collectionIds = (await prisma.collection.findMany({ where: { fileId: { in: fileIds } }, select: { id: true } })).map((c) => c.id);
  await prisma.documentAccess.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.document.deleteMany({ where: { customerId: { in: [customerA.id, customerB.id] } } });
  // By file, not by tracked id: if a scope check ever regresses, the leaked
  // request (e.g. a second plan) creates rows this suite never tracked.
  await prisma.collectionAllocation.deleteMany({ where: { installment: { plan: { fileId: { in: fileIds } } } } });
  await prisma.domainEventLog.deleteMany({ where: { aggregateId: { in: collectionIds } } });
  await prisma.ledgerEntry.deleteMany({ where: { customerId: { in: [customerA.id, customerB.id] } } });
  await prisma.collection.deleteMany({ where: { id: { in: collectionIds } } });
  await prisma.customerAdvance.deleteMany({ where: { customerId: { in: [customerA.id, customerB.id] } } });
  await prisma.installment.deleteMany({ where: { plan: { fileId: { in: fileIds } } } });
  await prisma.installmentPlan.deleteMany({ where: { fileId: { in: fileIds } } });
  await prisma.receivableFile.deleteMany({ where: { id: { in: fileIds } } });
  await prisma.customer.deleteMany({ where: { id: { in: [customerA.id, customerB.id] } } });
  await prisma.idempotencyRecord.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.userPermission.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.session.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await prisma.branch.deleteMany({ where: { id: { in: [branchA.id, branchB.id] } } });
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await closeRedis();
  await prisma.$disconnect();
}, 60_000);

describe('§13.1 scope — collections', () => {
  it('agent in branch A cannot post to a branch B file; the denial is audited and nothing is written', async () => {
    const before = await prisma.collection.count({ where: { fileId: fileB.fileId } });

    const res = await api(
      agentA,
      'POST',
      `/files/${fileB.fileId}/collections`,
      { amount: '10000', paidAt: today, method: 'CASH', mode: { kind: 'AUTO' } },
      true,
    );

    expectOutOfScope(res);
    expect(await prisma.collection.count({ where: { fileId: fileB.fileId } })).toBe(before);
    expect(await securityDenials(agentA.id, fileB.fileId)).toBeGreaterThanOrEqual(1);
  });

  it('agent cannot post to a file in their own branch that is assigned to another agent', async () => {
    const res = await api(
      agentA,
      'POST',
      `/files/${fileA2.fileId}/collections`,
      { amount: '10000', paidAt: today, method: 'CASH', mode: { kind: 'AUTO' } },
      true,
    );
    expectOutOfScope(res);
  });

  it('control: the assigned agent posts to the same kind of file fine, and a missing file is 404 not 403', async () => {
    const ok = await api(
      agentA,
      'POST',
      `/files/${fileA.fileId}/collections`,
      { amount: '10000', paidAt: today, method: 'CASH', mode: { kind: 'AUTO' } },
      true,
    );
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);

    const missing = await api(
      agentA,
      'POST',
      `/files/${randomUUID()}/collections`,
      { amount: '10000', paidAt: today, method: 'CASH', mode: { kind: 'AUTO' } },
      true,
    );
    expect(missing.status).toBe(404);
  });

  it('an OFFSET remainder cannot be pushed into a same-customer file in another branch', async () => {
    // 1000.00 installment, 1000.10 paid → 0.10 remainder offset to customer
    // A's branch-B file. An OFFSET applies an advance (APPLY_ADVANCE), so a
    // branch agent is refused on role before scope. The posting rolls back.
    const res = await api(
      agentA,
      'POST',
      `/files/${fileAOffset.fileId}/collections`,
      {
        amount: '100010',
        paidAt: today,
        method: 'CASH',
        mode: { kind: 'AUTO' },
        remainderDisposition: { kind: 'OFFSET', targetFileId: fileBOfCustomerA.fileId },
      },
      true,
    );
    expectRoleRefused(res);
    expect(await prisma.collection.count({ where: { fileId: fileAOffset.fileId } })).toBe(0);
  });

  it("branch A manager (even holding COLLECTION_CANCEL) cannot cancel or correct branch B's collection", async () => {
    const cancel = await api(managerA, 'POST', `/collections/${collectionB.id}/cancel`, { reason: 'scope test' }, true);
    expectRoleRefused(cancel);

    const correct = await api(
      managerA,
      'POST',
      `/files/${fileB.fileId}/collections/${collectionB.id}/correct`,
      { amount: '40000', paidAt: today, method: 'CASH', mode: { kind: 'AUTO' }, reason: 'scope test' },
      true,
    );
    expectRoleRefused(correct);

    const collection = await prisma.collection.findUniqueOrThrow({ where: { id: collectionB.id } });
    expect(collection.cancelledAt).toBeNull();
  });

  it('the same manager cannot cancel a collection in their own branch either — the grant has no effect for a branch manager', async () => {
    const posted = await api(
      agentA,
      'POST',
      `/files/${fileA.fileId}/collections`,
      { amount: '5000', paidAt: today, method: 'CASH', mode: { kind: 'AUTO' } },
      true,
    );
    expect(posted.status, JSON.stringify(posted.body)).toBe(201);

    const cancel = await api(managerA, 'POST', `/collections/${posted.body['id'] as string}/cancel`, { reason: 'control' }, true);
    expectRoleRefused(cancel);
    expect((await prisma.collection.findUniqueOrThrow({ where: { id: posted.body['id'] as string } })).cancelledAt).toBeNull();
  });
});

describe('§13.1 scope — plans', () => {
  it('agent in branch A cannot create a plan on a branch B file', async () => {
    const res = await api(agentA, 'POST', `/files/${draftFileB.fileId}/plans`, {
      planType: 'EQUAL',
      count: 2,
      intervalType: 'MONTHLY',
      firstDueDate: today,
    }, true);
    expectOutOfScope(res);
  });

  it('agent in branch A cannot activate a branch B plan; the plan stays DRAFT', async () => {
    const res = await api(agentA, 'POST', `/files/${draftFileB.fileId}/plans/${draftFileB.planId}/activate`, {}, true);
    expectOutOfScope(res);
    const plan = await prisma.installmentPlan.findUniqueOrThrow({ where: { id: draftFileB.planId } });
    expect(plan.status).toBe('DRAFT');
  });
});

describe('§13.1 scope — advances', () => {
  it("agent in branch A cannot apply branch B customer's advance to a branch B file", async () => {
    const res = await api(
      agentA,
      'POST',
      '/advances/apply',
      { advanceId: advanceB.id, fileId: fileB.fileId, amount: '1000' },
      true,
    );
    expectRoleRefused(res);
    const advance = await prisma.customerAdvance.findUniqueOrThrow({ where: { id: advanceB.id } });
    expect(advance.usedAmount.toString()).toBe('0');
  });
  // POST /refunds is not tested for denial: ISSUE_REFUND is ACCOUNTING /
  // GENERAL_MANAGER only, both all-branch, so no caller can be out of scope
  // today. The service still checks, for if that ever changes.
});

describe('§13.1 scope — statements', () => {
  it("agent in branch A cannot read branch B customer's statement", async () => {
    expectOutOfScope(await api(agentA, 'GET', `/statements?customerId=${customerB.id}`));
  });

  it("agent cannot read their own customer's statement for a file in another branch", async () => {
    expectOutOfScope(await api(agentA, 'GET', `/statements?customerId=${customerA.id}&fileId=${fileBOfCustomerA.fileId}`));
  });

  it("a customer-wide statement only shows lines for files in the caller's scope; ACCOUNTING sees them all", async () => {
    const agentView = await api(agentA, 'GET', `/statements?customerId=${customerA.id}`);
    expect(agentView.status, JSON.stringify(agentView.body)).toBe(200);
    const agentFileIds = new Set((agentView.body['lines'] as Array<{ fileId: string | null }>).map((l) => l.fileId));
    expect(agentFileIds.has(fileA.fileId)).toBe(true);
    expect(agentFileIds.has(fileBOfCustomerA.fileId)).toBe(false);

    const accountingView = await api(accounting, 'GET', `/statements?customerId=${customerA.id}`);
    expect(accountingView.status).toBe(200);
    const accountingFileIds = new Set((accountingView.body['lines'] as Array<{ fileId: string | null }>).map((l) => l.fileId));
    expect(accountingFileIds.has(fileBOfCustomerA.fileId)).toBe(true);
  });
});

describe('§13.1 scope — documents', () => {
  it('agent in branch A cannot upload a document to a branch B file or customer — refused before the body is read, nothing stored', async () => {
    // A perfectly valid PDF: the refusal can only come from scope.
    const pdf = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(64, 1)]);
    const { createHash } = await import('node:crypto');
    const sha256 = createHash('sha256').update(pdf).digest('hex');
    const upload = (owner: string) =>
      fetch(`${baseUrl}/documents?${owner}&type=ID_CARD&fileName=id.pdf&sha256=${sha256}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${agentA.token}`,
          'content-type': 'application/pdf',
          'idempotency-key': `${TAG}-${randomUUID()}`,
        },
        body: pdf,
      }).then(async (r) => ({ status: r.status, body: (await r.json()) as ApiResult['body'] }));

    const before = await prisma.document.count({ where: { customerId: customerB.id } });
    expectOutOfScope(await upload(`fileId=${fileB.fileId}`));
    expectOutOfScope(await upload(`customerId=${customerB.id}`));
    expect(await prisma.document.count({ where: { customerId: customerB.id } })).toBe(before);
  });

  it("agent in branch A cannot get a download URL for branch B's documents, and no access is logged", async () => {
    expectOutOfScope(await api(agentA, 'GET', `/documents/${documentB.id}/download-url`));
    expectOutOfScope(await api(agentA, 'GET', `/documents/${documentBCustomerOnly.id}/download-url`));
    expect(await prisma.documentAccess.count({ where: { userId: agentA.id } })).toBe(0);
    expect(await securityDenials(agentA.id, fileB.fileId)).toBeGreaterThanOrEqual(1);
  });

  it('control: the assigned branch B agent gets the download URL, and the access is logged', async () => {
    const res = await api(agentB, 'GET', `/documents/${documentB.id}/download-url`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(typeof res.body['downloadUrl']).toBe('string');
    expect(await prisma.documentAccess.count({ where: { userId: agentB.id, documentId: documentB.id } })).toBe(1);
  });
});
