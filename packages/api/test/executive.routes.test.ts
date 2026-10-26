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
// A second, fully separate branch (own staff, customer, files) for the
// branch-manager scope tests: nothing of it may reach h.manager's summary.
// Closed in the top-level afterAll — a harness's close() quits the
// process-wide redis client, so it must run after every test.
let other: Harness | undefined;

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
type Personnel = { staffId: string; name: string; rank: number; collectedInPeriod: string; activeFiles: number; overdueFiles: number; overdueRateBps: number | null };
type Summary = {
  scopeBranchId: string | null;
  personnelPerformance: Personnel[];
  asOf: string;
  dateFrom: string;
  dateTo: string;
  total: Figures;
  branches: Figures[];
  upcoming: Record<string, string>;
  monthlyCollections: { month: string; amount: string; dueInMonth: string; paidOfDueInMonth: string }[];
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
  // goes to the oldest, leaving 200,00 of it. That remainder is carried to
  // the second installment (§8.1 Devreden Bakiye), so it is late from that
  // installment's date: all 700,00 is 10 days late (8–30).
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
    data: { fileNo: `${h.tag}-CANC-1`, customerId: h.customer.id, branchId: cancelledOnlyBranch.id, type: 'TEDAVI', currency: 'TRY', totalAmount: '5000', status: 'CANCELLED' },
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
  await other?.close();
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
      overdueByBucket: { EARLY: '0', FOLLOW_UP: '70000', SERIOUS: '0', CRITICAL: '0', LEGAL_CANDIDATE: '0' }, // 200,00 carried to the 10-days-late installment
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

  it('accounting sees the same summary; agents and SYSTEM_ADMIN are refused', async () => {
    const acct = await summary(h.accounting);
    expect(acct.branches.find((b) => b.branchId === h.branch.id)).toMatchObject({ totalDebt: '210000' });
    expect((await h.call(h.agent, 'GET', `/dashboard/executive?${PERIOD}`)).status).toBe(403);
    expect((await h.call(admin, 'GET', `/dashboard/executive?${PERIOD}`)).status).toBe(403);
  });

  it('rejects a window that ends before it starts', async () => {
    const res = await h.call(gm, 'GET', `/dashboard/executive?dateFrom=${ymd(day(0))}&dateTo=${ymd(day(-5))}`);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
  });
});

describe('GET /dashboard/executive — monthly trend figures', () => {
  const thisMonth = ymd(day(0)).slice(0, 7);
  const fresh = async (query = ''): Promise<Summary> => {
    const { redis } = await import('../src/redis.js');
    const keys = await redis.keys('dashboard:v1:ALL:executive:*');
    if (keys.length > 0) await redis.del(...keys);
    return summary(gm, query);
  };
  const current = (s: Summary) => {
    const m = s.monthlyCollections.find((x) => x.month === thisMonth);
    expect(m).toBeDefined();
    return { amount: big(m?.amount ?? '0'), due: big(m?.dueInMonth ?? '0'), paid: big(m?.paidOfDueInMonth ?? '0') };
  };

  it('every month carries cash, due and paid-of-due, never paid above due', async () => {
    const s = await fresh(PERIOD);
    for (const m of s.monthlyCollections) {
      expect(m.month).toMatch(/^\d{4}-\d{2}$/);
      for (const v of [m.amount, m.dueInMonth, m.paidOfDueInMonth]) expect(v).toMatch(/^\d+$/);
      expect(big(m.paidOfDueInMonth), m.month).toBeLessThanOrEqual(big(m.dueInMonth));
    }
  });

  it('the current month equals the default month-to-date period figures', async () => {
    const s = await fresh();
    const c = current(s);
    expect(c.amount).toBe(big(s.total['collectedInPeriod'] as string));
    expect(c.due).toBe(big(s.total['dueInPeriod'] as string));
    expect(c.paid).toBe(big(s.total['paidOfDueInPeriod'] as string));
  });

  it('counts an installment due today (not one due tomorrow), and payments on it, exactly; a cancellation takes the payment back out', async () => {
    const before = current(await fresh());

    const f = await createActiveFile(h, '30000', {
      planType: 'CUSTOM',
      count: 2,
      intervalType: 'MONTHLY',
      firstDueDate: day(0),
      customLines: [
        { dueDate: day(0), amount: '10000' },
        { dueDate: day(1), amount: '20000' },
      ],
    });
    const opened = current(await fresh());
    expect(opened.due - before.due).toBe(10000n);
    expect(opened.paid).toBe(before.paid);
    expect(opened.amount).toBe(before.amount);

    const paid = await post(h, h.agent, f.fileId, { amount: '4000' });
    expect(paid.status, JSON.stringify(paid.body)).toBe(201);
    const afterPay = current(await fresh());
    expect(afterPay.amount - before.amount).toBe(4000n);
    expect(afterPay.paid - before.paid).toBe(4000n);
    expect(afterPay.due - before.due).toBe(10000n);

    const cancelled = await h.call(h.manager, 'POST', `/collections/${paid.body['id'] as string}/cancel`, { reason: 'monthly trend test reversal' });
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    const afterCancel = current(await fresh());
    expect(afterCancel.amount).toBe(before.amount);
    expect(afterCancel.paid).toBe(before.paid);
    expect(afterCancel.due - before.due).toBe(10000n);
  });
});

describe('GET /dashboard/executive — branch manager scope', () => {
  let o: Harness; // = o, non-optional inside this block
  let orphanManager: Actor;

  beforeAll(async () => {
    other = await setupHarness('EXOT');
    o = other;
    const { signAccessToken } = await import('../src/security/jwt.js');
    const user = await h.prisma.user.create({
      data: { email: `${h.tag.toLowerCase()}-orphan-bm@example.com`, passwordHash: 'x', fullName: `${h.tag} orphan bm`, role: 'BRANCH_MANAGER' },
    });
    const session = await h.prisma.session.create({
      data: { userId: user.id, refreshTokenHash: `${h.tag}-orphan-${randomUUID()}`, familyId: randomUUID(), expiresAt: new Date(Date.now() + 3_600_000), mfaAt: new Date() },
    });
    orphanManager = {
      id: user.id,
      sessionId: session.id,
      token: await signAccessToken({ sub: user.id, role: 'BRANCH_MANAGER', branchId: null, sessionId: session.id, mfa: true }),
    };
  }, 120_000);

  afterAll(async () => {
    await h.prisma.session.deleteMany({ where: { userId: orphanManager.id } });
    await h.prisma.user.deleteMany({ where: { id: orphanManager.id } });
  }, 60_000);

  const clearCache = async (): Promise<void> => {
    const { redis } = await import('../src/redis.js');
    const keys = await redis.keys('dashboard:v1:*:executive:*');
    if (keys.length > 0) await redis.del(...keys);
  };
  const figures = (f: Figures) => {
    const { branchId: _b, branchName: _n, rank: _r, ...rest } = f;
    return rest;
  };

  it('sees only their own branch: one branch row, and the total is exactly that branch as the GM sees it', async () => {
    await clearCache();
    const [bm, all] = [await summary(h.manager), await summary(gm)];
    expect(bm.scopeBranchId).toBe(h.branch.id);
    expect(all.scopeBranchId).toBeNull();
    expect(bm.branches.map((b) => b.branchId)).toEqual([h.branch.id]);
    const gmRow = all.branches.find((b) => b.branchId === h.branch.id);
    expect(gmRow).toBeDefined();
    expect(figures(bm.total)).toEqual(figures(gmRow as Figures));
    expect(figures(bm.branches[0] as Figures)).toEqual(figures(gmRow as Figures));
  });

  it('another branch’s new file and cash change nothing for the branch manager, and exactly that much for the GM', async () => {
    await clearCache();
    const bmBefore = await summary(h.manager, '');
    const gmBefore = await summary(gm, '');

    const f = await createActiveFile(o, '50000', { planType: 'CUSTOM', count: 1, intervalType: 'MONTHLY', firstDueDate: day(0), customLines: [{ dueDate: day(0), amount: '50000' }] });
    const paid = await post(o, o.agent, f.fileId, { amount: '7777' });
    expect(paid.status, JSON.stringify(paid.body)).toBe(201);

    await clearCache();
    const bmAfter = await summary(h.manager, '');
    const gmAfter = await summary(gm, '');

    // Every byte of the branch manager's summary is unchanged: figures,
    // monthly trend and personnel.
    expect(bmAfter).toEqual(bmBefore);

    expect(big(gmAfter.total['collectedInPeriod'] as string) - big(gmBefore.total['collectedInPeriod'] as string)).toBe(7777n);
    expect(big(gmAfter.total['dueInPeriod'] as string) - big(gmBefore.total['dueInPeriod'] as string)).toBe(50000n);
    const month = (s: Summary) => s.monthlyCollections.at(-1) ?? { amount: '0', dueInMonth: '0', paidOfDueInMonth: '0' };
    expect(big(month(gmAfter).amount) - big(month(gmBefore).amount)).toBe(7777n);
    expect(big(month(gmAfter).dueInMonth) - big(month(gmBefore).dueInMonth)).toBe(50000n);
    expect(gmAfter.personnelPerformance.find((p) => p.staffId === o.agent.id)).toMatchObject({ collectedInPeriod: '7777', activeFiles: 1 });
  });

  it('lists only their branch’s people; another branch’s staff never appear', async () => {
    await clearCache();
    const bm = await summary(h.manager);
    const ids = bm.personnelPerformance.map((p) => p.staffId);
    expect(ids).toContain(h.agent.id);
    expect(ids).toContain(h.manager.id); // idle, still listed — at zero
    expect(ids).not.toContain(o.agent.id);
    expect(ids).not.toContain(o.manager.id);
    expect(bm.personnelPerformance.find((p) => p.staffId === h.manager.id)).toMatchObject({ collectedInPeriod: '0', activeFiles: 0, overdueFiles: 0, overdueRateBps: null });
  });

  it('a cached all-branches summary is never served to the branch manager, nor theirs to the GM', async () => {
    await clearCache();
    expect((await summary(gm)).scopeBranchId).toBeNull();
    const bm = await summary(h.manager);
    expect(bm.scopeBranchId).toBe(h.branch.id);
    expect(bm.branches.map((b) => b.branchId)).toEqual([h.branch.id]);

    await clearCache();
    await summary(h.manager);
    const all = await summary(gm);
    expect(all.scopeBranchId).toBeNull();
    expect(all.branches.map((b) => b.branchId)).toEqual(expect.arrayContaining([h.branch.id, o.branch.id]));
  });

  it('cannot widen the scope by asking for another branch', async () => {
    await clearCache();
    const res = await h.call(h.manager, 'GET', `/dashboard/executive?${PERIOD}&branchId=${o.branch.id}`);
    expect(res.status).toBe(200);
    const s = res.body as unknown as Summary;
    expect(s.scopeBranchId).toBe(h.branch.id);
    expect(s.branches.map((b) => b.branchId)).toEqual([h.branch.id]);
  });

  it('a branch manager with no branch is refused', async () => {
    expect((await h.call(orphanManager, 'GET', `/dashboard/executive?${PERIOD}`)).status).toBe(403);
  });
});

describe('GET /dashboard/executive — personnel performance', () => {
  it('the people’s cash adds up to the period’s cash, in both scopes', async () => {
    for (const actor of [gm, h.manager]) {
      const s = await summary(actor);
      expect(s.personnelPerformance.reduce((acc, p) => acc + big(p.collectedInPeriod), 0n)).toBe(big(s.total['collectedInPeriod'] as string));
    }
  });

  it('counts the agent’s assigned active files and the overdue ones, like the branch figures', async () => {
    const s = await summary(h.manager);
    const agent = s.personnelPerformance.find((p) => p.staffId === h.agent.id);
    // Every active file of this branch was opened (and so is assigned) by h.agent.
    expect(agent).toMatchObject({ activeFiles: s.total['activeFileCount'], overdueFiles: s.total['overdueFileCount'] });
    expect(agent?.overdueRateBps).toBe(Math.floor((Number(s.total['overdueFileCount']) * 10000) / Number(s.total['activeFileCount'])));
  });

  it('ranked 1..n by cash, highest first; never more overdue than active files', async () => {
    const s = await summary(gm);
    const list = s.personnelPerformance;
    expect(list.map((p) => p.rank)).toEqual(list.map((_, i) => i + 1));
    for (let i = 1; i < list.length; i++) {
      expect(big((list[i - 1] as Personnel).collectedInPeriod)).toBeGreaterThanOrEqual(big((list[i] as Personnel).collectedInPeriod));
    }
    for (const p of list) expect(p.overdueFiles).toBeLessThanOrEqual(p.activeFiles);
  });
});
