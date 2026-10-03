import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createActiveFile, day, post, setupHarness, type Actor, type Harness } from './support/moneyHarness.js';

// GET /dashboard/executive — the owner / general-manager summary. Built on
// a fresh branch with a known portfolio so every figure of that branch can
// be asserted exactly; the company-wide total shares the database with the
// other suites, so it is checked through invariants instead.
let h: Harness;
let gm: Actor;
let admin: Actor;
// Branches that must not appear: one with no files at all, one whose only
// file was cancelled.
let emptyBranch: { id: string };
let cancelledOnlyBranch: { id: string };
let cancelledFile: { id: string };
// File B — still has open balance for the daily drill-down's delta test.
let fileB: { fileId: string };

const ymd = (d: { year: number; month: number; day: number }): string =>
  `${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`;
const PERIOD = `dateFrom=${ymd(day(-45))}&dateTo=${ymd(day(0))}`;

type Figures = Record<string, unknown> & {
  branchId: string | null;
  totalDebt: string;
  settled: string;
  notYetDue: string;
  overdue: string;
  overdueByBucket: Record<string, string>;
  rank?: number;
};
type Summary = {
  asOf: string;
  dateFrom: string;
  dateTo: string;
  total: Figures;
  branches: Figures[];
  upcoming: Record<string, string>;
  monthlyCollections: { month: string; amount: string }[];
};

beforeAll(async () => {
  h = await setupHarness('EXEC');
  const { signAccessToken } = await import('../src/security/jwt.js');
  const make = async (role: 'GENERAL_MANAGER' | 'SYSTEM_ADMIN', name: string): Promise<Actor> => {
    const user = await h.prisma.user.create({
      data: { email: `${h.tag.toLowerCase()}-${name}@example.com`, passwordHash: 'x', fullName: `${h.tag} ${name}`, role },
    });
    const session = await h.prisma.session.create({
      data: { userId: user.id, refreshTokenHash: `${h.tag}-${name}-${randomUUID()}`, familyId: randomUUID(), expiresAt: new Date(Date.now() + 3_600_000), mfaAt: new Date() },
    });
    return { id: user.id, sessionId: session.id, token: await signAccessToken({ sub: user.id, role, branchId: null, sessionId: session.id, mfa: true }) };
  };
  gm = await make('GENERAL_MANAGER', 'gm');
  admin = await make('SYSTEM_ADMIN', 'admin');

  // File A: 1.200,00 = 200,00 down payment (collected at activation) + two
  // installments of 500,00 due 40 and 10 days ago. A 300,00 payment then
  // goes to the oldest: 200,00 left 40 days late (31–60), 500,00 left 10
  // days late (8–30).
  const a = await createActiveFile(
    h,
    '120000',
    {
      planType: 'CUSTOM',
      count: 2,
      intervalType: 'MONTHLY',
      firstDueDate: day(-40),
      customLines: [
        { dueDate: day(-40), amount: '50000' },
        { dueDate: day(-10), amount: '50000' },
      ],
    },
    '20000',
  );
  const paid = await post(h, h.agent, a.fileId, { amount: '30000' });
  expect(paid.status, JSON.stringify(paid.body)).toBe(201);

  // File B: 900,00 in three installments, all in the future: in 5, 45 and
  // 100 days.
  const b = await createActiveFile(h, '90000', {
    planType: 'CUSTOM',
    count: 3,
    intervalType: 'MONTHLY',
    firstDueDate: day(5),
    customLines: [
      { dueDate: day(5), amount: '30000' },
      { dueDate: day(45), amount: '30000' },
      { dueDate: day(100), amount: '30000' },
    ],
  });

  fileB = b;

  // A payment later cancelled (reversed): never counted as collected.
  const mistaken = await post(h, h.agent, b.fileId, { amount: '10000' });
  expect(mistaken.status, JSON.stringify(mistaken.body)).toBe(201);
  const cancelled = await h.call(h.manager, 'POST', `/collections/${mistaken.body['id'] as string}/cancel`, { reason: 'posted to the wrong file' });
  expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);

  // File C: 100,00 due 2 days ago, paid in full → COMPLETED. Out of the
  // active portfolio, but its cash and its due installment count in the
  // period.
  const c = await createActiveFile(h, '10000', { planType: 'CUSTOM', count: 1, intervalType: 'MONTHLY', firstDueDate: day(-2), customLines: [{ dueDate: day(-2), amount: '10000' }] });
  const settledC = await post(h, h.agent, c.fileId, { amount: '10000' });
  expect(settledC.status, JSON.stringify(settledC.body)).toBe(201);
  expect((await h.prisma.receivableFile.findUniqueOrThrow({ where: { id: c.fileId } })).status).toBe('COMPLETED');

  emptyBranch = await h.prisma.branch.create({ data: { code: `${h.tag}-EMPTY`, name: `${h.tag} Empty` } });
  cancelledOnlyBranch = await h.prisma.branch.create({ data: { code: `${h.tag}-CANC`, name: `${h.tag} Cancelled only` } });
  cancelledFile = await h.prisma.receivableFile.create({
    data: { fileNo: `${h.tag}-CANC-1`, customerId: h.customer.id, branchId: cancelledOnlyBranch.id, type: 'TREATMENT', currency: 'TRY', totalAmount: '5000', status: 'CANCELLED' },
  });

  const { redis } = await import('../src/redis.js');
  const stale = await redis.keys('dashboard:v1:ALL:executive:*');
  if (stale.length > 0) await redis.del(...stale);
}, 120_000);

afterAll(async () => {
  await h.prisma.receivableFile.delete({ where: { id: cancelledFile.id } });
  await h.prisma.branch.deleteMany({ where: { id: { in: [emptyBranch.id, cancelledOnlyBranch.id] } } });
  const ids = [gm, admin].map((a) => a.id);
  await h.prisma.session.deleteMany({ where: { userId: { in: ids } } });
  await h.prisma.user.deleteMany({ where: { id: { in: ids } } });
  await h.close();
}, 60_000);

const summary = async (actor: Actor, query = PERIOD): Promise<Summary> => {
  const res = await h.call(actor, 'GET', `/dashboard/executive?${query}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as unknown as Summary;
};

const big = (s: string): bigint => BigInt(s);
const sumBuckets = (b: Record<string, string>): bigint => Object.values(b).reduce((acc, v) => acc + big(v), 0n);

describe('GET /dashboard/executive', () => {
  it('reports the branch exactly: active portfolio only, period cash from every file, cancelled cash excluded', async () => {
    const s = await summary(gm);
    const mine = s.branches.find((b) => b.branchId === h.branch.id);
    expect(mine).toBeDefined();
    expect(mine).toMatchObject({
      activeFileCount: 2,
      overdueFileCount: 1,
      totalDebt: '210000',
      settled: '50000', // 200,00 down payment + 300,00 paid
      notYetDue: '90000',
      overdue: '70000',
      overdueByBucket: { EARLY: '0', FOLLOW_UP: '50000', SERIOUS: '20000', CRITICAL: '0', LEGAL_CANDIDATE: '0' },
      collectedInPeriod: '60000', // A's 500,00 + C's 100,00; B's cancelled 100,00 excluded
      dueInPeriod: '110000', // A's two installments + C's
      paidOfDueInPeriod: '40000',
      settledBps: 2380, // 50.000 / 210.000, floored
      overdueShareBps: 4375, // 70.000 / 160.000
      periodCollectionBps: 3636, // 40.000 / 110.000, floored
    });
  });

  it('leaves out branches with no real file: none at all, or only cancelled ones', async () => {
    const s = await summary(gm);
    const ids = s.branches.map((b) => b.branchId);
    expect(ids).toContain(h.branch.id);
    expect(ids).not.toContain(emptyBranch.id);
    expect(ids).not.toContain(cancelledOnlyBranch.id);
  });

  it('the company total is the sum of the branches, and every part adds up', async () => {
    const s = await summary(gm);
    const t = s.total;
    expect(t.branchId).toBeNull();
    for (const key of ['totalDebt', 'settled', 'notYetDue', 'overdue', 'collectedInPeriod', 'dueInPeriod', 'paidOfDueInPeriod'] as const) {
      expect(s.branches.reduce((acc, b) => acc + big(b[key] as string), 0n), key).toBe(big(t[key] as string));
    }
    for (const f of [t, ...s.branches]) {
      expect(big(f.settled) + big(f.notYetDue) + big(f.overdue)).toBe(big(f.totalDebt));
      expect(sumBuckets(f.overdueByBucket)).toBe(big(f.overdue));
    }
    expect(sumBuckets(s.upcoming)).toBe(big(t.notYetDue));
  });

  it('ranks branches 1..n and echoes the window it used', async () => {
    const s = await summary(gm);
    expect(s.branches.map((b) => b.rank)).toEqual(s.branches.map((_, i) => i + 1));
    expect(s.dateFrom).toBe(ymd(day(-45)));
    expect(s.dateTo).toBe(ymd(day(0)));
    expect(s.asOf).toBe(ymd(day(0)));
  });

  it('gives six months of collections ending with the current month, including this branch’s cash', async () => {
    const s = await summary(gm);
    expect(s.monthlyCollections).toHaveLength(6);
    expect(s.monthlyCollections.at(-1)?.month).toBe(ymd(day(0)).slice(0, 7));
    expect(big(s.monthlyCollections.at(-1)?.amount ?? '0')).toBeGreaterThanOrEqual(60000n);
  });

  it('defaults the window to month-to-date', async () => {
    const s = await summary(gm, '');
    expect(s.dateFrom).toBe(`${ymd(day(0)).slice(0, 8)}01`);
    expect(s.dateTo).toBe(ymd(day(0)));
  });

  it('accounting sees the same summary; branch staff and SYSTEM_ADMIN are refused', async () => {
    const acct = await summary(h.accounting);
    expect(acct.branches.find((b) => b.branchId === h.branch.id)).toMatchObject({ totalDebt: '210000' });
    expect((await h.call(h.manager, 'GET', `/dashboard/executive?${PERIOD}`)).status).toBe(403);
    expect((await h.call(h.agent, 'GET', `/dashboard/executive?${PERIOD}`)).status).toBe(403);
    expect((await h.call(admin, 'GET', `/dashboard/executive?${PERIOD}`)).status).toBe(403);
  });

  it('rejects a window that ends before it starts', async () => {
    const res = await h.call(gm, 'GET', `/dashboard/executive?dateFrom=${ymd(day(0))}&dateTo=${ymd(day(-5))}`);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
  });
});

type Daily = { month: string; asOf: string; total: string; days: { date: string; amount: string; count: number }[] };

const clearExecutiveCache = async (): Promise<void> => {
  const { redis } = await import('../src/redis.js');
  const keys = await redis.keys('dashboard:v1:ALL:executive*');
  if (keys.length > 0) await redis.del(...keys);
};

const daily = async (actor: Actor, month: string): Promise<Daily> => {
  const res = await h.call(actor, 'GET', `/dashboard/executive/collections-daily?month=${month}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as unknown as Daily;
};

describe('GET /dashboard/executive/collections-daily', () => {
  const thisMonth = ymd(day(0)).slice(0, 7);
  const todayKey = ymd(day(0));
  const amountOn = (d: Daily, date: string): bigint => big(d.days.find((x) => x.date === date)?.amount ?? '0');
  const countOn = (d: Daily, date: string): number => d.days.find((x) => x.date === date)?.count ?? 0;

  it('lists every day of the month, zero-filled, and the days add up to the total', async () => {
    await clearExecutiveCache();
    const d = await daily(gm, thisMonth);
    const [y = 0, m = 0] = thisMonth.split('-').map(Number);
    expect(d.month).toBe(thisMonth);
    expect(d.asOf).toBe(todayKey);
    expect(d.days).toHaveLength(new Date(Date.UTC(y, m, 0)).getUTCDate());
    expect(d.days.map((x) => x.date)).toEqual(d.days.map((_, i) => `${thisMonth}-${String(i + 1).padStart(2, '0')}`));
    expect(d.days.reduce((acc, x) => acc + big(x.amount), 0n)).toBe(big(d.total));
    // This suite's own cash today: A's 300,00 + C's 100,00 (the 200,00 down
    // payment too, when activation books it as a collection); B's cancelled
    // 100,00 is not counted.
    expect(amountOn(d, todayKey)).toBeGreaterThanOrEqual(40000n);
  });

  it('matches the month’s bar on the six-month chart exactly', async () => {
    await clearExecutiveCache();
    const [d, s] = await Promise.all([daily(gm, thisMonth), summary(gm)]);
    expect(s.monthlyCollections.find((m) => m.month === thisMonth)?.amount).toBe(d.total);
  });

  it('a new payment lands on its paid day; cancelling it takes it back out', async () => {
    await clearExecutiveCache();
    const before = await daily(gm, thisMonth);

    const paid = await post(h, h.agent, fileB.fileId, { amount: '12345' });
    expect(paid.status, JSON.stringify(paid.body)).toBe(201);
    await clearExecutiveCache();
    const after = await daily(gm, thisMonth);
    expect(amountOn(after, todayKey) - amountOn(before, todayKey)).toBe(12345n);
    expect(countOn(after, todayKey) - countOn(before, todayKey)).toBe(1);
    expect(big(after.total) - big(before.total)).toBe(12345n);
    for (const x of after.days.filter((x) => x.date !== todayKey)) {
      expect(x.amount, x.date).toBe(before.days.find((b) => b.date === x.date)?.amount);
    }

    const cancelled = await h.call(h.manager, 'POST', `/collections/${paid.body['id'] as string}/cancel`, { reason: 'drill-down test reversal' });
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    await clearExecutiveCache();
    const reverted = await daily(gm, thisMonth);
    expect(reverted.total).toBe(before.total);
    expect(countOn(reverted, todayKey)).toBe(countOn(before, todayKey));
  });

  it('a month with no collections is all zeros, February included', async () => {
    const d = await daily(gm, '1999-02');
    expect(d.days).toHaveLength(28);
    expect(d.total).toBe('0');
    expect(d.days.every((x) => x.amount === '0' && x.count === 0)).toBe(true);
    expect((await daily(gm, '2000-02')).days).toHaveLength(29);
  });

  it('accounting may drill down; branch staff and SYSTEM_ADMIN are refused', async () => {
    expect((await daily(h.accounting, thisMonth)).month).toBe(thisMonth);
    for (const actor of [h.manager, h.agent, admin]) {
      expect((await h.call(actor, 'GET', `/dashboard/executive/collections-daily?month=${thisMonth}`)).status).toBe(403);
    }
  });

  it('rejects a missing or malformed month', async () => {
    for (const q of ['', '?month=2026-13', '?month=2026-00', '?month=2026-5', '?month=2026-05-01', '?month=abc']) {
      const res = await h.call(gm, 'GET', `/dashboard/executive/collections-daily${q}`);
      expect(res.status, q).toBe(400);
    }
  });
});
