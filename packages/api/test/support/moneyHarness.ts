import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';

import type { Permission, PrismaClient, Role } from '@prisma/client';
import { expect } from 'vitest';

import { uniqueTestPhone } from './identity.js';

// Shared harness for the money-route suites (plans/activation,
// cancellation/correction, overpayments/refunds). Same pattern as the other
// *.routes.test.ts suites: the real Express app on an ephemeral port, the
// real Postgres and Redis from packages/api/.env, fixtures under a unique
// tag, torn down by branch afterwards.
//
// Every scenario asserts three things: the HTTP response, the resulting rows
// (ledger, allocations, installment status), and — via expectBooksBalance —
// that the §12.3 nightly reconciliation finds nothing wrong with those rows.
// The reconciliation checks are an independent oracle: they recompute from
// immutable sources and compare against every cache.

const envPath = fileURLToPath(new URL('../../.env', import.meta.url));
const match = /^DATABASE_URL="?(.*?)"?$/m.exec(readFileSync(envPath, 'utf-8'));
if (!match?.[1]) {
  throw new Error('money route suites require a real DATABASE_URL in packages/api/.env to run against');
}
process.env['DATABASE_URL'] = process.env['TEST_DATABASE_URL'] ?? match[1]; // TEST_DATABASE_URL: run against a separate test database

export type Actor = { id: string; token: string; sessionId: string };
export type Json = Record<string, unknown> & { error?: { code: string; message?: string } };
export type Res = { status: number; body: Json };

export type Harness = {
  prisma: PrismaClient;
  tag: string;
  baseUrl: string; // for raw requests whose body may not be JSON (e.g. a 429)
  branch: { id: string };
  customer: { id: string };
  agent: Actor;
  // BRANCH_MANAGER. Still holds a COLLECTION_CANCEL grant from before the
  // client's 2026-10-29 decision; a branch manager is no longer eligible
  // for it, so every suite also shows the grant has no effect.
  manager: Actor;
  accounting: Actor; // ACCOUNTING + REFUND_ISSUE + COLLECTION_CANCEL
  gm: Actor; // GENERAL_MANAGER, no grants (suites add what they need)
  call: (actor: Actor, method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, body?: unknown, key?: string | null) => Promise<Res>;
  // Another user (any role, own branch or a second branch made for the
  // suite), removed by close() with the rest.
  makeUser: (role: Role, name: string, permissions: Permission[], branch?: 'same' | 'other' | 'none') => Promise<Actor>;
  // A second branch, created on first use (for cross-branch scope tests).
  otherBranch: () => Promise<{ id: string }>;
  // Switches `customer` to a brand-new one. Call in beforeEach: every test
  // then owns its customer, so one test's advances, refunds or findings can
  // never leak into another's assertions or oracle run.
  freshCustomer: () => Promise<void>;
  resetRateLimits: () => Promise<void>;
  close: () => Promise<void>;
};

export const today = (): { year: number; month: number; day: number } => {
  const d = new Date();
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
};

// A LocalDate `offset` days from today (UTC calendar, like toLocalDate).
export const day = (offset: number): { year: number; month: number; day: number } => {
  const d = new Date();
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + offset));
  return { year: t.getUTCFullYear(), month: t.getUTCMonth() + 1, day: t.getUTCDate() };
};

export const iso = (d: { year: number; month: number; day: number }): string =>
  `${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}T00:00:00.000Z`;

export const setupHarness = async (tagPrefix: string): Promise<Harness> => {
  const { prisma } = await import('../../src/db.js');
  const { createApp } = await import('../../src/app.js');
  const { redis } = await import('../../src/redis.js');
  const { signAccessToken } = await import('../../src/security/jwt.js');

  const tag = `${tagPrefix}-${Date.now()}`;
  const server: Server = createApp().listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const resetRateLimits = async (): Promise<void> => {
    const keys = await redis.keys('rl:*');
    if (keys.length > 0) await redis.del(...keys);
  };

  const branch = await prisma.branch.create({ data: { code: `${tag}-B`, name: `${tag} Branch` } });

  const makeActor = async (role: Role, name: string, permissions: Permission[], branchScoped: boolean, branchId: string = branch.id): Promise<Actor> => {
    const user = await prisma.user.create({
      data: {
        email: `${tag.toLowerCase()}-${name}@example.com`,
        passwordHash: 'x',
        fullName: `${tag} ${name}`,
        role,
        branchId: branchScoped ? branchId : null,
      },
    });
    for (const permission of permissions) {
      await prisma.userPermission.create({ data: { userId: user.id, permission, grantedBy: user.id } });
    }
    const now = new Date();
    const session = await prisma.session.create({
      data: {
        userId: user.id,
        refreshTokenHash: `${tag}-${name}-${randomUUID()}`,
        familyId: randomUUID(),
        expiresAt: new Date(now.getTime() + 3_600_000),
      },
    });
    const token = await signAccessToken({
      sub: user.id,
      role,
      branchId: branchScoped ? branchId : null,
      sessionId: session.id,
    });
    return { id: user.id, token, sessionId: session.id };
  };

  const extraUserIds: string[] = [];
  const extraBranchIds: string[] = [];
  let other: { id: string } | undefined;
  const otherBranch = async (): Promise<{ id: string }> => {
    other ??= await prisma.branch.create({ data: { code: `${tag}-B2`, name: `${tag} Branch 2` } });
    if (!extraBranchIds.includes(other.id)) extraBranchIds.push(other.id);
    return other;
  };

  const agent = await makeActor('COLLECTION_AGENT', 'agent', [], true);
  const manager = await makeActor('BRANCH_MANAGER', 'manager', ['COLLECTION_CANCEL'], true);
  const accounting = await makeActor('ACCOUNTING', 'accounting', ['REFUND_ISSUE', 'COLLECTION_CANCEL'], false);
  const gm = await makeActor('GENERAL_MANAGER', 'harness-gm', [], false);
  let customerSeq = 0;
  const newCustomer = () =>
    prisma.customer.create({
      data: {
        customerNo: `${tag}-C${++customerSeq}`,
        type: 'INDIVIDUAL',
        fullName: `${tag} Customer ${customerSeq}`,
        phone: uniqueTestPhone(),
        branchId: branch.id,
        assignedUserId: agent.id,
      },
    });
  const customer = await newCustomer();

  // Writes (POST/PATCH/DELETE) get a fresh Idempotency-Key unless one is given (or null = omit).
  const call: Harness['call'] = async (actor, method, path, body, key) => {
    const headers: Record<string, string> = { authorization: `Bearer ${actor.token}` };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if ((method === 'POST' || method === 'PATCH' || method === 'PUT' || method === 'DELETE') && key !== null) headers['idempotency-key'] = key ?? `${tag}-${randomUUID()}`;
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : {}) as Json };
  };

  const close = async (): Promise<void> => {
    const customerIds = (await prisma.customer.findMany({ where: { branchId: { in: [branch.id, ...extraBranchIds] } }, select: { id: true } })).map((c) => c.id);
    const fileIds = (await prisma.receivableFile.findMany({ where: { customerId: { in: customerIds } }, select: { id: true } })).map((f) => f.id);
    const planIds = (await prisma.installmentPlan.findMany({ where: { fileId: { in: fileIds } }, select: { id: true } })).map((p) => p.id);
    const installmentIds = (await prisma.installment.findMany({ where: { planId: { in: planIds } }, select: { id: true } })).map((i) => i.id);
    const collectionIds = (await prisma.collection.findMany({ where: { fileId: { in: fileIds } }, select: { id: true } })).map((c) => c.id);
    const refundIds = (await prisma.refund.findMany({ where: { customerId: { in: customerIds } }, select: { id: true } })).map((r) => r.id);
    const advanceIds = (await prisma.customerAdvance.findMany({ where: { customerId: { in: customerIds } }, select: { id: true } })).map((a) => a.id);
    const userIds = [agent.id, manager.id, accounting.id, gm.id];
    const entityIds = [...fileIds, ...planIds, ...installmentIds, ...collectionIds, ...refundIds, ...advanceIds];

    await prisma.reconciliationFinding.deleteMany({ where: { entityId: { in: entityIds } } });
    await prisma.domainEventLog.deleteMany({ where: { aggregateId: { in: entityIds } } });
    await prisma.collectionAllocation.deleteMany({ where: { OR: [{ collectionId: { in: collectionIds } }, { installmentId: { in: installmentIds } }] } });
    await prisma.ledgerEntry.deleteMany({ where: { customerId: { in: customerIds } } });
    await prisma.refund.deleteMany({ where: { id: { in: refundIds } } });
    // Collections that replaced others point at them (replacesId): clear the
    // links before deleting, since delete order within one call is arbitrary.
    await prisma.collection.updateMany({ where: { id: { in: collectionIds } }, data: { replacesId: null, fundedByAdvanceId: null } });
    await prisma.collection.deleteMany({ where: { id: { in: collectionIds } } });
    await prisma.customerAdvance.deleteMany({ where: { id: { in: advanceIds } } });
    // Change requests and plan versions point at each other (basePlanId /
    // resultPlanId ↔ changeRequestId): unlink the plans, then delete the
    // adjustments, the requests and only then the plans.
    await prisma.installmentPlan.updateMany({ where: { id: { in: planIds } }, data: { changeRequestId: null } });
    await prisma.debtAdjustment.deleteMany({ where: { fileId: { in: fileIds } } });
    await prisma.changeRequest.deleteMany({ where: { fileId: { in: fileIds } } });
    await prisma.installment.updateMany({ where: { id: { in: installmentIds } }, data: { sourceInstallmentId: null } });
    await prisma.installment.deleteMany({ where: { id: { in: installmentIds } } });
    await prisma.installmentPlan.updateMany({ where: { id: { in: planIds } }, data: { supersedesId: null } });
    await prisma.installmentPlan.deleteMany({ where: { id: { in: planIds } } });
    await prisma.receivableFile.deleteMany({ where: { id: { in: fileIds } } });
    await prisma.customer.deleteMany({ where: { id: { in: customerIds } } });
    await prisma.idempotencyRecord.deleteMany({ where: { userId: { in: [...userIds, ...extraUserIds] } } });
    await prisma.staffNotification.deleteMany({ where: { userId: { in: [...userIds, ...extraUserIds] } } });
    await prisma.userPermission.deleteMany({ where: { userId: { in: [...userIds, ...extraUserIds] } } });
    await prisma.session.deleteMany({ where: { userId: { in: [...userIds, ...extraUserIds] } } });
    await prisma.user.deleteMany({ where: { id: { in: [...userIds, ...extraUserIds] } } });
    for (const id of extraBranchIds) {
      await prisma.branch.delete({ where: { id } });
    }
    await prisma.branch.delete({ where: { id: branch.id } });
    // redis is a process-wide client: a suite running two harnesses closes
    // it with the first, so the second must not touch it again.
    const redisOpen = redis.status === 'ready';
    if (redisOpen) await resetRateLimits();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (redisOpen) await redis.quit();
    await prisma.$disconnect();
  };

  const harness: Harness = {
    prisma,
    tag,
    baseUrl,
    branch,
    customer,
    agent,
    manager,
    accounting,
    gm,
    call,
    makeUser: async (role, name, permissions, where = role === 'COLLECTION_AGENT' || role === 'BRANCH_MANAGER' ? 'same' : 'none') => {
      const branchId = where === 'other' ? (await otherBranch()).id : branch.id;
      const actor = await makeActor(role, name, permissions, where !== 'none', branchId);
      extraUserIds.push(actor.id);
      return actor;
    },
    otherBranch,
    resetRateLimits,
    close,
    freshCustomer: async () => {
      harness.customer = await newCustomer();
    },
  };
  return harness;
};

// ── Builders ────────────────────────────────────────────────────────────────

export type PlanInput = {
  planType: 'EQUAL' | 'CUSTOM' | 'HYBRID';
  count: number;
  intervalType: 'MONTHLY' | 'WEEKLY' | 'BIWEEKLY' | 'BIMONTHLY' | 'QUARTERLY';
  firstDueDate: { year: number; month: number; day: number };
  fixedDueDay?: number;
  customLines?: Array<{ dueDate: { year: number; month: number; day: number }; amount: string }>;
};

export type ActiveFile = {
  fileId: string;
  planId: string;
  installments: Array<{ id: string; seq: number; amount: string; dueDate: string; status: string }>;
};

export const createDraftFile = async (h: Harness, totalAmount: string, downPayment = '0'): Promise<string> => {
  const res = await h.call(h.agent, 'POST', '/files', {
    customerId: h.customer.id,
    branchId: h.branch.id,
    type: 'TEDAVI',
    currency: 'TRY',
    totalAmount,
    ...(downPayment !== '0' ? { downPayment } : {}),
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  expect(res.body['status']).toBe('DRAFT');
  return res.body['id'] as string;
};

// A file taken DRAFT → ACTIVE entirely through the real routes.
export const createActiveFile = async (
  h: Harness,
  totalAmount: string,
  plan: PlanInput,
  downPayment = '0',
): Promise<ActiveFile> => {
  const fileId = await createDraftFile(h, totalAmount, downPayment);
  const created = await h.call(h.agent, 'POST', `/files/${fileId}/plans`, plan);
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const planId = created.body['id'] as string;
  const activated = await h.call(
    h.agent,
    'POST',
    `/files/${fileId}/plans/${planId}/activate`,
    downPayment !== '0' ? { downPaymentMethod: 'CASH' } : {},
  );
  expect(activated.status, JSON.stringify(activated.body)).toBe(200);
  return { fileId, planId, installments: activated.body['installments'] as ActiveFile['installments'] };
};

export const post = (h: Harness, actor: Actor, fileId: string, body: Record<string, unknown>, key?: string) =>
  h.call(actor, 'POST', `/files/${fileId}/collections`, { paidAt: today(), method: 'CASH', mode: { kind: 'AUTO' }, ...body }, key);

// ── Readers ────────────────────────────────────────────────────────────────

const minor = (d: { toString(): string }): string => {
  // Decimal(18,2) → minor-unit string, exact (no float).
  const [whole = '0', frac = ''] = d.toString().split('.');
  const negative = whole.startsWith('-');
  const digits = `${negative ? whole.slice(1) : whole}${frac.padEnd(2, '0').slice(0, 2)}`.replace(/^0+(?=\d)/, '');
  return negative && digits !== '0' ? `-${digits}` : digits;
};

export const readInstallments = async (h: Harness, planId: string) =>
  (await h.prisma.installment.findMany({ where: { planId }, orderBy: { seq: 'asc' } })).map((i) => ({
    id: i.id,
    seq: i.seq,
    amount: minor(i.amount),
    paidAmount: minor(i.paidAmount),
    status: i.status,
    dueDate: i.dueDate.toISOString(),
  }));

export const readLedger = async (h: Harness, where: { fileId?: string; customerId?: string }) =>
  (await h.prisma.ledgerEntry.findMany({ where, orderBy: [{ entryDate: 'asc' }, { createdAt: 'asc' }] })).map((e) => ({
    id: e.id,
    entryType: e.entryType,
    debit: minor(e.debit),
    credit: minor(e.credit),
    fileId: e.fileId,
    sourceType: e.sourceType,
    sourceId: e.sourceId,
    reversesId: e.reversesId,
  }));

// Plan activation books the file's DEBT (a debit for the whole totalAmount,
// §5). Assertions about *cash* — "the ledger says 1100.00 arrived",
// "cancelling nets to zero" — are about movements after that; this drops the
// DEBT recognition line so they read as intended. Anything about activation
// itself asserts the DEBT line explicitly instead.
export const cashMovements = <T extends { entryType: string }>(ledger: T[]): T[] => ledger.filter((e) => e.entryType !== 'DEBT');

export const readAllocations = async (h: Harness, collectionId: string) =>
  (await h.prisma.collectionAllocation.findMany({ where: { collectionId }, orderBy: { amount: 'desc' } })).map((a) => ({
    installmentId: a.installmentId,
    amount: minor(a.amount),
    isReversal: a.isReversal,
  }));

export const readAdvances = async (h: Harness) =>
  (await h.prisma.customerAdvance.findMany({ where: { customerId: h.customer.id }, orderBy: { createdAt: 'asc' } })).map((a) => ({
    id: a.id,
    amount: minor(a.amount),
    usedAmount: minor(a.usedAmount),
    sourceCollectionId: a.sourceCollectionId,
    voidedAt: a.voidedAt,
  }));

// ── The oracle ─────────────────────────────────────────────────────────────

// Runs all seven §12.3 checks and asserts none of them found anything about
// this test's own rows (other rows in the shared dev database are not this
// test's business). Findings for these rows are removed afterwards so one
// test's failure never leaks into the next.
export const expectBooksBalance = async (h: Harness): Promise<void> => {
  const { runNightlyReconciliation } = await import('../../src/services/reconciliation.service.js');
  await runNightlyReconciliation(new Date());

  const fileIds = (await h.prisma.receivableFile.findMany({ where: { customerId: h.customer.id }, select: { id: true } })).map((f) => f.id);
  const planIds = (await h.prisma.installmentPlan.findMany({ where: { fileId: { in: fileIds } }, select: { id: true } })).map((p) => p.id);
  const installmentIds = (await h.prisma.installment.findMany({ where: { planId: { in: planIds } }, select: { id: true } })).map((i) => i.id);
  const collectionIds = (await h.prisma.collection.findMany({ where: { fileId: { in: fileIds } }, select: { id: true } })).map((c) => c.id);
  const advanceIds = (await h.prisma.customerAdvance.findMany({ where: { customerId: h.customer.id }, select: { id: true } })).map((a) => a.id);
  const ids = [...fileIds, ...planIds, ...installmentIds, ...collectionIds, ...advanceIds];

  const findings = await h.prisma.reconciliationFinding.findMany({
    where: { entityId: { in: ids } },
    select: { checkName: true, entityType: true, entityId: true, expected: true, actual: true, note: true },
  });
  await h.prisma.reconciliationFinding.deleteMany({ where: { entityId: { in: ids } } });
  expect(findings, `reconciliation found: ${JSON.stringify(findings, null, 1)}`).toEqual([]);
};
