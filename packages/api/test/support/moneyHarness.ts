import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';

import type { Permission, PrismaClient, Role } from '@prisma/client';
import { expect } from 'vitest';

import { uniqueTestPhone } from './identity.js';













const envPath = fileURLToPath(new URL('../../.env', import.meta.url));
const match = /^DATABASE_URL="?(.*?)"?$/m.exec(readFileSync(envPath, 'utf-8'));
if (!match?.[1]) {
  throw new Error('money route suites require a real DATABASE_URL in packages/api/.env to run against');
}
process.env['DATABASE_URL'] = process.env['TEST_DATABASE_URL'] ?? match[1]; 

export type Actor = { id: string; token: string; sessionId: string };
export type Json = Record<string, unknown> & { error?: { code: string; message?: string } };
export type Res = { status: number; body: Json };

export type Harness = {
  prisma: PrismaClient;
  tag: string;
  baseUrl: string; 
  branch: { id: string };
  customer: { id: string };
  agent: Actor;
  manager: Actor; 
  accounting: Actor; 
  call: (actor: Actor, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown, key?: string | null) => Promise<Res>;
  
  
  
  freshCustomer: () => Promise<void>;
  resetRateLimits: () => Promise<void>;
  close: () => Promise<void>;
};

export const today = (): { year: number; month: number; day: number } => {
  const d = new Date();
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
};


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

  const makeActor = async (role: Role, name: string, permissions: Permission[], branchScoped: boolean): Promise<Actor> => {
    const user = await prisma.user.create({
      data: {
        email: `${tag.toLowerCase()}-${name}@example.com`,
        passwordHash: 'x',
        fullName: `${tag} ${name}`,
        role,
        branchId: branchScoped ? branch.id : null,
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
        mfaAt: now,
        stepUpAt: now,
      },
    });
    const token = await signAccessToken({
      sub: user.id,
      role,
      branchId: branchScoped ? branch.id : null,
      sessionId: session.id,
      mfa: true,
    });
    return { id: user.id, token, sessionId: session.id };
  };

  const agent = await makeActor('COLLECTION_AGENT', 'agent', [], true);
  const manager = await makeActor('BRANCH_MANAGER', 'manager', ['COLLECTION_CANCEL'], true);
  const accounting = await makeActor('ACCOUNTING', 'accounting', ['REFUND_ISSUE', 'COLLECTION_CANCEL'], false);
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

  
  const call: Harness['call'] = async (actor, method, path, body, key) => {
    const headers: Record<string, string> = { authorization: `Bearer ${actor.token}` };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if ((method === 'POST' || method === 'PATCH' || method === 'DELETE') && key !== null) headers['idempotency-key'] = key ?? `${tag}-${randomUUID()}`;
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : {}) as Json };
  };

  const close = async (): Promise<void> => {
    const customerIds = (await prisma.customer.findMany({ where: { branchId: branch.id }, select: { id: true } })).map((c) => c.id);
    const fileIds = (await prisma.receivableFile.findMany({ where: { customerId: { in: customerIds } }, select: { id: true } })).map((f) => f.id);
    const planIds = (await prisma.installmentPlan.findMany({ where: { fileId: { in: fileIds } }, select: { id: true } })).map((p) => p.id);
    const installmentIds = (await prisma.installment.findMany({ where: { planId: { in: planIds } }, select: { id: true } })).map((i) => i.id);
    const collectionIds = (await prisma.collection.findMany({ where: { fileId: { in: fileIds } }, select: { id: true } })).map((c) => c.id);
    const refundIds = (await prisma.refund.findMany({ where: { customerId: { in: customerIds } }, select: { id: true } })).map((r) => r.id);
    const advanceIds = (await prisma.customerAdvance.findMany({ where: { customerId: { in: customerIds } }, select: { id: true } })).map((a) => a.id);
    const userIds = [agent.id, manager.id, accounting.id];
    const entityIds = [...fileIds, ...planIds, ...installmentIds, ...collectionIds, ...refundIds, ...advanceIds];

    await prisma.reconciliationFinding.deleteMany({ where: { entityId: { in: entityIds } } });
    await prisma.domainEventLog.deleteMany({ where: { aggregateId: { in: entityIds } } });
    await prisma.collectionAllocation.deleteMany({ where: { OR: [{ collectionId: { in: collectionIds } }, { installmentId: { in: installmentIds } }] } });
    await prisma.ledgerEntry.deleteMany({ where: { customerId: { in: customerIds } } });
    await prisma.refund.deleteMany({ where: { id: { in: refundIds } } });
    
    
    await prisma.collection.updateMany({ where: { id: { in: collectionIds } }, data: { replacesId: null, fundedByAdvanceId: null } });
    await prisma.collection.deleteMany({ where: { id: { in: collectionIds } } });
    await prisma.customerAdvance.deleteMany({ where: { id: { in: advanceIds } } });
    await prisma.installment.deleteMany({ where: { id: { in: installmentIds } } });
    await prisma.installmentPlan.deleteMany({ where: { id: { in: planIds } } });
    await prisma.receivableFile.deleteMany({ where: { id: { in: fileIds } } });
    await prisma.customer.deleteMany({ where: { id: { in: customerIds } } });
    await prisma.idempotencyRecord.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.userPermission.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.session.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.branch.delete({ where: { id: branch.id } });
    
    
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
    call,
    resetRateLimits,
    close,
    freshCustomer: async () => {
      harness.customer = await newCustomer();
    },
  };
  return harness;
};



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



const minor = (d: { toString(): string }): string => {
  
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
