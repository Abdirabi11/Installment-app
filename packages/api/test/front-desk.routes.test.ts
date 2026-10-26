import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createActiveFile, day, post, setupHarness, type Actor, type Harness } from './support/moneyHarness.js';
import { uniqueTestPhone } from './support/identity.js';

// Banko Ekranı: GET /dashboard/front-desk/{expected,collected,missed}
// through the real app. The point of these tests is §13.1: an agent sees
// only their own files, a branch manager their branch, nobody another
// branch — whatever they put in the query string.

let h: Harness;
let otherAgent: Actor;
let admin: Actor;
let foreignBranch: { id: string };
let myFileId: string;
let otherFileNo: string;
let foreignFileNo: string;
const created: { customers: string[]; files: string[] } = { customers: [], files: [] };

type Page = { items: Array<Record<string, unknown>>; total: number; totalAmount: string; window: { from: string; to: string } | null };

beforeAll(async () => {
  h = await setupHarness('BANKO');
  const { signAccessToken } = await import('../src/security/jwt.js');
  foreignBranch = await h.prisma.branch.create({ data: { code: `${h.tag}-FB`, name: `${h.tag} Foreign` } });
  const make = async (role: 'COLLECTION_AGENT' | 'SYSTEM_ADMIN', name: string, branchId: string | null): Promise<Actor> => {
    const user = await h.prisma.user.create({
      data: { email: `${h.tag.toLowerCase()}-${name}@example.com`, passwordHash: 'x', fullName: `${h.tag} ${name}`, role, branchId },
    });
    const session = await h.prisma.session.create({
      data: { userId: user.id, refreshTokenHash: `${h.tag}-${name}-${randomUUID()}`, familyId: randomUUID(), expiresAt: new Date(Date.now() + 3_600_000), mfaAt: new Date(), stepUpAt: new Date() },
    });
    return { id: user.id, sessionId: session.id, token: await signAccessToken({ sub: user.id, role, branchId, sessionId: session.id, mfa: true }) };
  };
  otherAgent = await make('COLLECTION_AGENT', 'other', h.branch.id);
  admin = await make('SYSTEM_ADMIN', 'admin', null);

  // Mine (h.agent): 3 000,00 ₺ in three weekly installments due 10 and 3
  // days ago and in 4 days; 500,00 ₺ collected today goes to the oldest.
  const mine = await createActiveFile(h, '300000', { planType: 'EQUAL', count: 3, intervalType: 'WEEKLY', firstDueDate: day(-10) });
  myFileId = mine.fileId;
  expect((await post(h, h.agent, myFileId, { amount: '50000' })).status).toBe(201);

  // A colleague's file in the same branch, and a file in another branch —
  // each with one unpaid installment due yesterday.
  const seed = async (branchId: string, assignedUserId: string | null, suffix: string, type: 'TEDAVI' | 'ORTODONTI' = 'TEDAVI'): Promise<string> => {
    const customer = await h.prisma.customer.create({
      data: { customerNo: `${h.tag}-${suffix}`, type: 'INDIVIDUAL', fullName: `${h.tag} Hasta ${suffix}`, phone: uniqueTestPhone(), branchId, assignedUserId },
    });
    const fileNo = `${h.tag}-F${suffix}`;
    const file = await h.prisma.receivableFile.create({
      data: { fileNo, customerId: customer.id, branchId, assignedUserId, type, currency: 'TRY', totalAmount: '2000.00', status: 'ACTIVE' },
    });
    const plan = await h.prisma.installmentPlan.create({ data: { fileId: file.id, version: 1, planType: 'EQUAL', intervalType: 'MONTHLY', installmentCount: 1, status: 'ACTIVE' } });
    const y = day(-1);
    await h.prisma.installment.create({ data: { planId: plan.id, seq: 1, dueDate: new Date(Date.UTC(y.year, y.month - 1, y.day)), amount: '2000.00', status: 'OVERDUE' } });
    created.customers.push(customer.id);
    created.files.push(file.id);
    return fileNo;
  };
  otherFileNo = await seed(h.branch.id, otherAgent.id, 'O', 'ORTODONTI');
  foreignFileNo = await seed(foreignBranch.id, null, 'X');
}, 60_000);

afterAll(async () => {
  await h.prisma.installment.deleteMany({ where: { plan: { fileId: { in: created.files } } } });
  await h.prisma.installmentPlan.deleteMany({ where: { fileId: { in: created.files } } });
  await h.prisma.receivableFile.deleteMany({ where: { id: { in: created.files } } });
  await h.prisma.customer.deleteMany({ where: { id: { in: created.customers } } });
  const ids = [otherAgent.id, admin.id];
  await h.prisma.session.deleteMany({ where: { userId: { in: ids } } });
  await h.prisma.user.deleteMany({ where: { id: { in: ids } } });
  await h.prisma.branch.delete({ where: { id: foreignBranch.id } });
  await h.close();
}, 60_000);

const get = async (actor: Actor, list: string, qs = ''): Promise<Page> => {
  const res = await h.call(actor, 'GET', `/dashboard/front-desk/${list}${qs}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as unknown as Page;
};
const fileNos = (p: Page) => p.items.map((i) => i['fileNo']);

describe('Banko Ekranı — agent (own portfolio)', () => {
  it('missed: both past-due installments, most recent first, with what is still owed', async () => {
    const missed = await get(h.agent, 'missed');
    expect(missed.total).toBe(2);
    expect(missed.totalAmount).toBe('150000'); // 1 000 − 500 + 1 000
    // The first installment's 500,00 shortfall is carried to the second
    // (§8.1 Devreden Bakiye): both are owed on the second's date, 3 days
    // ago, and listed in installment order.
    expect(missed.items.map((i) => i['remainingAmount'])).toEqual(['50000', '100000']);
    expect(missed.items.map((i) => i['daysOverdue'])).toEqual([3, 3]);
    expect(missed.items[0]).toMatchObject({ fileId: myFileId, customerId: h.customer.id, customerName: expect.stringContaining(h.tag) });
    expect(missed.window).toBeNull();
  });

  it('expected: this week has the installment due in 4 days; today has none', async () => {
    const week = await get(h.agent, 'expected');
    expect(week.total).toBe(1);
    expect(week.items[0]).toMatchObject({ fileId: myFileId, remainingAmount: '100000', daysOverdue: 0 });
    expect(week.window).not.toBeNull();
    expect(week.window!.from <= week.window!.to).toBe(true);
    expect((await get(h.agent, 'expected', '?window=TODAY')).total).toBe(0);
  });

  it('collected: what they took, today and this week', async () => {
    for (const w of ['TODAY', 'WEEK']) {
      const p = await get(h.agent, 'collected', `?window=${w}`);
      expect(p.total).toBe(1);
      expect(p.totalAmount).toBe('50000');
      expect(p.items[0]).toMatchObject({ fileId: myFileId, postedById: h.agent.id, amount: '50000' });
    }
  });

  it('never sees a colleague’s or another branch’s patients, whatever the query string says', async () => {
    const missed = await get(h.agent, 'missed', `?branchId=${foreignBranch.id}&staffId=${otherAgent.id}`);
    expect(fileNos(missed)).not.toContain(otherFileNo);
    expect(fileNos(missed)).not.toContain(foreignFileNo);
    expect((await get(otherAgent, 'missed')).items.map((i) => i['fileNo'])).toEqual([otherFileNo]);
    expect((await get(otherAgent, 'collected')).total).toBe(0);
  });
});

describe('Banko Ekranı — branch manager (whole branch)', () => {
  it('sees every agent’s files in the branch, never another branch', async () => {
    const missed = await get(h.manager, 'missed');
    expect(fileNos(missed)).toContain(otherFileNo);
    expect(fileNos(missed)).not.toContain(foreignFileNo);
    expect(missed.total).toBe(3);
    expect(missed.totalAmount).toBe('350000');
    // Each row carries its file's Alacak Türü, for the Tedavi / Ortodonti badge.
    const typeOf = (fileNo: string) => missed.items.find((i) => i['fileNo'] === fileNo)?.['fileType'];
    expect(typeOf(otherFileNo)).toBe('ORTODONTI');
    expect(missed.items.filter((i) => i['fileId'] === myFileId).map((i) => i['fileType'])).toEqual(['TEDAVI', 'TEDAVI']);
    const collected = await get(h.manager, 'collected');
    expect(collected.items[0]?.['fileType']).toBe('TEDAVI');
    expect(collected.items.map((i) => i['postedById'])).toEqual([h.agent.id]);
    expect(collected.items[0]?.['postedByName']).toContain(h.tag);
  });
});

describe('Banko Ekranı — access and validation', () => {
  it('SYSTEM_ADMIN is refused', async () => {
    expect((await h.call(admin, 'GET', '/dashboard/front-desk/missed')).status).toBe(403);
  });

  it.each(['?window=MONTH', '?pageSize=101', '?page=0'])('400 for %s', async (qs) => {
    expect((await h.call(h.agent, 'GET', `/dashboard/front-desk/expected${qs}`)).status).toBe(400);
  });

  it('pages: pageSize 1 gives one row and the full total', async () => {
    const first = await get(h.agent, 'missed', '?pageSize=1');
    const second = await get(h.agent, 'missed', '?pageSize=1&page=2');
    expect([first.items.length, second.items.length, first.total]).toEqual([1, 1, 2]);
    expect(first.items[0]?.['installmentId']).not.toBe(second.items[0]?.['installmentId']);
    expect((await get(h.agent, 'missed', '?pageSize=1&page=3')).items).toEqual([]);
  });
});
