import { randomUUID } from 'node:crypto';

import type { FinancialAuditEntry, FinancialAuditPage } from '@alacak-takip/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createActiveFile, day, post, setupHarness, type Actor, type Harness } from './support/moneyHarness.js';

// GET /admin/financial-audit — the financial trail, for SYSTEM_ADMIN and
// GENERAL_MANAGER. Built on a fresh branch: a file is opened and activated,
// a payment posted and another posted then cancelled, all through the real
// API, so the rows read back are exactly what the services wrote.
let h: Harness;
let gm: Actor;
let admin: Actor;
let fileId: string;
let fileNo: string;
let customerNo: string;
let customerName: string;
let cancelledId: string;

// Today in İstanbul, as the screen's date filter means it.
const istanbulToday = (offsetDays = 0): string => new Date(Date.now() + 3 * 3_600_000 + offsetDays * 86_400_000).toISOString().slice(0, 10);

beforeAll(async () => {
  h = await setupHarness('FAUD');
  const { signAccessToken } = await import('../src/security/jwt.js');
  const make = async (role: 'GENERAL_MANAGER' | 'SYSTEM_ADMIN', name: string): Promise<Actor> => {
    const user = await h.prisma.user.create({
      data: { email: `${h.tag.toLowerCase()}-${name}@example.com`, passwordHash: 'x', fullName: `${h.tag} ${name}`, role },
    });
    const session = await h.prisma.session.create({
      data: { userId: user.id, refreshTokenHash: `${h.tag}-${name}-${randomUUID()}`, familyId: randomUUID(), expiresAt: new Date(Date.now() + 3_600_000) },
    });
    return { id: user.id, sessionId: session.id, token: await signAccessToken({ sub: user.id, role, branchId: null, sessionId: session.id }) };
  };
  gm = await make('GENERAL_MANAGER', 'gm');
  admin = await make('SYSTEM_ADMIN', 'admin');

  // 1.200,00 file: 200,00 down payment + two installments of 500,00.
  ({ fileId } = await createActiveFile(
    h,
    '120000',
    {
      planType: 'CUSTOM',
      count: 2,
      intervalType: 'MONTHLY',
      firstDueDate: day(-10),
      customLines: [
        { dueDate: day(-10), amount: '50000' },
        { dueDate: day(20), amount: '50000' },
      ],
    },
    '20000',
  ));
  const file = await h.prisma.receivableFile.findUniqueOrThrow({ where: { id: fileId }, include: { customer: true } });
  fileNo = file.fileNo;
  customerNo = file.customer.customerNo;
  customerName = file.customer.fullName;

  const posted = await post(h, h.agent, fileId, { amount: '30000' });
  expect(posted.status, JSON.stringify(posted.body)).toBe(201);

  const mistaken = await post(h, h.agent, fileId, { amount: '12500' });
  expect(mistaken.status, JSON.stringify(mistaken.body)).toBe(201);
  cancelledId = mistaken.body['id'] as string;
  const cancelled = await h.call(h.accounting, 'POST', `/collections/${cancelledId}/cancel`, { reason: 'Yanlış dosyaya girildi' });
  expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
}, 120_000);

afterAll(async () => {
  const ids = [gm, admin].map((a) => a.id);
  await h.prisma.session.deleteMany({ where: { userId: { in: ids } } });
  await h.prisma.user.deleteMany({ where: { id: { in: ids } } });
  await h.close();
}, 60_000);

const trail = async (actor: Actor, query: string): Promise<FinancialAuditPage> => {
  const res = await h.call(actor, 'GET', `/admin/financial-audit?${query}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as unknown as FinancialAuditPage;
};

// Everything this suite's agent and accounting user did, newest first
// (accounting cancels: CANCEL_COLLECTION is ACCOUNTING / GENERAL_MANAGER).
const mine = async (actor: Actor, extra = ''): Promise<FinancialAuditEntry[]> => {
  const byAgent = await trail(actor, `userId=${h.agent.id}&pageSize=100${extra}`);
  const byAccounting = await trail(actor, `userId=${h.accounting.id}&pageSize=100${extra}`);
  return [...byAgent.items, ...byAccounting.items];
};

describe('GET /admin/financial-audit', () => {
  it('shows who did what, on which file and customer, for how much and why', async () => {
    const rows = await mine(gm);
    const actions = rows.map((r) => r.action).sort();
    // The down payment taken at activation is recorded in the plan.activate row, not as its own posting.
    expect(actions).toEqual(['collection.cancel', 'collection.post', 'collection.post', 'file.create', 'plan.activate'].sort());

    const agentName = (await h.prisma.user.findUniqueOrThrow({ where: { id: h.agent.id } })).fullName;
    const accountingName = (await h.prisma.user.findUniqueOrThrow({ where: { id: h.accounting.id } })).fullName;
    const ref = { file: { id: fileId, fileNo }, customer: { id: h.customer.id, customerNo, name: customerName }, currency: 'TRY' };

    const posted = rows.find((r) => r.action === 'collection.post' && r.amount === '30000');
    expect(posted).toMatchObject({ ...ref, user: { id: h.agent.id, name: agentName }, reason: null, details: { mode: 'AUTO', allocationCount: 1 } });

    const cancel = rows.find((r) => r.action === 'collection.cancel');
    expect(cancel).toMatchObject({ ...ref, user: { id: h.accounting.id, name: accountingName }, amount: '12500', reason: 'Yanlış dosyaya girildi' });

    expect(rows.find((r) => r.action === 'file.create')).toMatchObject({ ...ref, amount: '120000', details: { downPayment: '20000' } });
    expect(rows.find((r) => r.action === 'plan.activate')).toMatchObject({ ...ref, amount: '120000', details: { installmentCount: 2, downPayment: '20000' } });
  });

  it('is newest first and paginates with a true total', async () => {
    const all = await trail(gm, `userId=${h.agent.id}&pageSize=100`);
    const times = all.items.map((r) => r.occurredAt);
    expect(times).toEqual([...times].sort().reverse());
    const first = await trail(gm, `userId=${h.agent.id}&pageSize=2&page=1`);
    const second = await trail(gm, `userId=${h.agent.id}&pageSize=2&page=2`);
    expect(first.total).toBe(all.total);
    expect(first.items.map((r) => r.id)).toEqual(all.items.slice(0, 2).map((r) => r.id));
    expect(second.items.map((r) => r.id)).toEqual(all.items.slice(2, 4).map((r) => r.id));
  });

  it('filters by action type', async () => {
    const posts = await trail(gm, `userId=${h.agent.id}&action=collection.post`);
    expect(posts.items.length).toBe(2); // the two postings (the down payment lives in plan.activate)
    expect(posts.items.every((r) => r.action === 'collection.post')).toBe(true);
    expect((await trail(gm, `userId=${h.agent.id}&action=refund.issue`)).total).toBe(0);
  });

  it('filters by whole İstanbul calendar days', async () => {
    expect((await mine(gm, `&dateFrom=${istanbulToday()}&dateTo=${istanbulToday()}`)).length).toBe(5);
    expect((await mine(gm, `&dateFrom=${istanbulToday(1)}`)).length).toBe(0);
    expect((await mine(gm, `&dateTo=${istanbulToday(-1)}`)).length).toBe(0);
  });

  it('withholds customer names from SYSTEM_ADMIN, who sees the customer number only', async () => {
    const rows = await mine(admin);
    expect(rows.length).toBe(5);
    for (const r of rows) expect(r.customer).toEqual({ id: h.customer.id, customerNo, name: null });
  });

  it('lists the people in the trail for the user filter', async () => {
    const res = await h.call(gm, 'GET', '/admin/financial-audit/actors');
    expect(res.status).toBe(200);
    const ids = (res.body['items'] as Array<{ id: string }>).map((a) => a.id);
    expect(ids).toEqual(expect.arrayContaining([h.agent.id, h.accounting.id]));
    expect(ids).not.toContain(gm.id); // has done nothing financial
  });

  it('refuses branch staff and accounting, and rejects bad filters', async () => {
    for (const actor of [h.agent, h.manager, h.accounting]) {
      for (const path of ['/admin/financial-audit', '/admin/financial-audit/actors']) {
        const res = await h.call(actor, 'GET', path);
        expect(res.status, path).toBe(403);
        expect(res.body.error?.code).toBe('ROLE_NOT_ELIGIBLE');
      }
    }
    for (const bad of ['action=customer.update', 'dateFrom=2026-10-05&dateTo=2026-10-01', 'dateFrom=2026-02-30', 'userId=not-a-uuid', 'pageSize=1000']) {
      expect((await h.call(gm, 'GET', `/admin/financial-audit?${bad}`)).status, bad).toBe(400);
    }
  });
});
