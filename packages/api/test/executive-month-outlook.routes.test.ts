import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createActiveFile, post, setupHarness, type Harness, type PlanInput } from './support/moneyHarness.js';

// GET /dashboard/executive → monthOutlook, the dashboard's three bars:
// Bu Ay Tahsil Edilen, Bu Ay Geciken, Gelecek Ay Beklenen. Asserted
// exactly through the branch manager, whose summary covers only this
// suite's own branch; dates are built from today's İstanbul date so the
// figures hold on any day of any month.
let h: Harness;
type LocalDate = { year: number; month: number; day: number };
let today: LocalDate;
let next: { year: number; month: number };
// The fixture files by number, for the drill-down lists below.
const fileIds: Record<'f1' | 'f2' | 'f3' | 'f4' | 'f5' | 'f6', string> = { f1: '', f2: '', f3: '', f4: '', f5: '', f6: '' };

type Outlook = { month: string; nextMonth: string; collectedThisMonth: string; missedThisMonth: string; expectedNextMonth: string };

const ym = (d: { year: number; month: number }): string => `${d.year}-${String(d.month).padStart(2, '0')}`;
const one = (dueDate: LocalDate, amount: string): PlanInput => ({ planType: 'CUSTOM', count: 1, intervalType: 'MONTHLY', firstDueDate: dueDate, customLines: [{ dueDate, amount }] });

beforeAll(async () => {
  h = await setupHarness('OUTL');
  const { istanbulDate } = await import('../src/services/localDate.util.js');
  today = istanbulDate(new Date());
  next = today.month === 12 ? { year: today.year + 1, month: 1 } : { year: today.year, month: today.month + 1 };
  const monthStart = { year: today.year, month: today.month, day: 1 };
  const afterNext = next.month === 12 ? { year: next.year + 1, month: 1, day: 5 } : { year: next.year, month: next.month + 1, day: 5 };
  const lastMonth = new Date(Date.UTC(today.year, today.month - 1, 0)); // last day of the previous month
  const lastMonthDay = { year: lastMonth.getUTCFullYear(), month: lastMonth.getUTCMonth() + 1, day: lastMonth.getUTCDate() };

  // 1. 1.000,00 due on the 1st, unpaid: missed this month (unless today is the 1st).
  fileIds.f1 = (await createActiveFile(h, '100000', one(monthStart, '100000'))).fileId;

  // 2. Carry into next month (§8.1): 600,00 due on the 1st, 200,00 paid
  //    today; the 400,00 left is carried to the 500,00 due next month on
  //    the 15th. Not missed — it is owed next month now: 900,00 expected.
  const carry = await createActiveFile(h, '110000', {
    planType: 'CUSTOM',
    count: 2,
    intervalType: 'MONTHLY',
    firstDueDate: monthStart,
    customLines: [
      { dueDate: monthStart, amount: '60000' },
      { dueDate: { ...next, day: 15 }, amount: '50000' },
    ],
  });
  fileIds.f2 = carry.fileId;
  expect((await post(h, h.agent, carry.fileId, { amount: '20000' })).status).toBe(201);

  // 3. 300,00 due next month on the 10th, and 700,00 the month after: only
  //    the first is next month's.
  fileIds.f3 = (await createActiveFile(h, '100000', {
    planType: 'CUSTOM',
    count: 2,
    intervalType: 'MONTHLY',
    firstDueDate: { ...next, day: 10 },
    customLines: [
      { dueDate: { ...next, day: 10 }, amount: '30000' },
      { dueDate: afterNext, amount: '70000' },
    ],
  })).fileId;

  // 4. 250,00 due today: not missed yet, and not next month's.
  fileIds.f4 = (await createActiveFile(h, '25000', one(today, '25000'))).fileId;

  // 5. 800,00 due last month, unpaid: overdue, but not this month's miss.
  fileIds.f5 = (await createActiveFile(h, '80000', one(lastMonthDay, '80000'))).fileId;

  // 6. 400,00 due next month on the 20th; 150,00 posted today and then
  //    cancelled: never counted as cash, and the 400,00 stays expected.
  const f6 = await createActiveFile(h, '40000', one({ ...next, day: 20 }, '40000'));
  fileIds.f6 = f6.fileId;
  const mistaken = await post(h, h.agent, f6.fileId, { amount: '15000' });
  expect(mistaken.status).toBe(201);
  const cancelled = await h.call(h.accounting, 'POST', `/collections/${mistaken.body['id'] as string}/cancel`, { reason: 'posted to the wrong file' });
  expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);

}, 120_000);

afterAll(async () => {
  await h.close();
}, 60_000);

// The summary is cached 60s and cleared by the outbox fan-out on
// CollectionPosted (a worker the tests don't run), so every read here
// clears the cache first, as executive.routes.test.ts does.
const outlook = async (actor: Harness['manager']): Promise<Outlook> => {
  const { redis } = await import('../src/redis.js');
  const cached = await redis.keys('dashboard:v1:*:executive:*');
  if (cached.length > 0) await redis.del(...cached);
  const res = await h.call(actor, 'GET', '/dashboard/executive');
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body['monthOutlook'] as Outlook;
};

describe('month outlook', () => {
  it('the three bars for the branch, respecting effective due dates and the carry', async () => {
    const o = await outlook(h.manager);
    expect(o).toEqual({
      month: ym(today),
      nextMonth: ym(next),
      collectedThisMonth: '20000', // file 2's 200,00; the cancelled 150,00 is not cash
      // File 1's 1.000,00 — once the 1st is behind us. File 2's carried
      // 400,00, today's 250,00 and last month's 800,00 are not this month's miss.
      missedThisMonth: today.day > 1 ? '100000' : '0',
      // 400,00 carried + 500,00 (file 2) + 300,00 (file 3) + 400,00 (file 6).
      expectedNextMonth: '160000',
    });
  });

  it('the carried remainder sits on next month’s installment date', async () => {
    const carried = await h.prisma.installment.findMany({
      where: { plan: { status: 'ACTIVE', file: { branchId: h.branch.id } }, carriedDueDate: { not: null } },
      select: { carriedDueDate: true },
    });
    expect(carried.map((c) => c.carriedDueDate?.toISOString().slice(0, 10))).toEqual([`${ym(next)}-15`]);
  });

  it('a payment moves money from the expected / missed bars into the collected one', async () => {
    const f = await createActiveFile(h, '50000', one({ ...next, day: 25 }, '50000'));
    const before = await outlook(h.manager);
    expect(BigInt(before.expectedNextMonth)).toBe(160000n + 50000n);
    expect((await post(h, h.agent, f.fileId, { amount: '50000' })).status).toBe(201); // paid in full, early
    const after = await outlook(h.manager);
    expect(after.collectedThisMonth).toBe('70000');
    expect(after.expectedNextMonth).toBe('160000');
  });

  it('company-wide (GM / accounting) is at least the branch’s figures', async () => {
    const branch = await outlook(h.manager);
    const all = await outlook(h.accounting);
    for (const k of ['collectedThisMonth', 'missedThisMonth', 'expectedNextMonth'] as const) {
      expect(BigInt(all[k])).toBeGreaterThanOrEqual(BigInt(branch[k]));
    }
  });

  it('collection agents do not get the executive summary', async () => {
    expect((await h.call(h.agent, 'GET', '/dashboard/executive')).status).toBe(403);
  });
});

// The red and blue bars link to /files?dueDateFrom&dueDateTo (web
// lib/drilldown.ts monthOutlookMissedHref / monthOutlookExpectedHref). The
// list must hold exactly the files the bar sums — same predicate, same days.
describe('month outlook drill-down (/files?dueDateFrom&dueDateTo)', () => {
  const day = (d: LocalDate): string => `${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`;
  const listIds = async (params: Record<string, string>): Promise<string[]> => {
    const res = await h.call(h.manager, 'GET', `/files?${new URLSearchParams({ status: 'ACTIVE', pageSize: '100', ...params }).toString()}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return (res.body['items'] as Array<{ id: string }>).map((f) => f.id).sort();
  };

  it('Bu Ay Geciken: due this month before today, still owed — not the carried, today’s or last month’s', async () => {
    if (today.day === 1) return; // the bar is empty and has no link on the 1st
    const yesterday = new Date(Date.UTC(today.year, today.month - 1, today.day - 1));
    const ids = await listIds({ dueDateFrom: day({ ...today, day: 1 }), dueDateTo: yesterday.toISOString().slice(0, 10) });
    expect(ids).toEqual([fileIds.f1]);
  });

  it('Gelecek Ay Beklenen: owed next month by effective due date, the carried remainder included', async () => {
    const last = new Date(Date.UTC(next.year, next.month, 0)).getUTCDate();
    const ids = await listIds({ dueDateFrom: day({ ...next, day: 1 }), dueDateTo: day({ ...next, day: last }) });
    expect(ids).toEqual([fileIds.f2, fileIds.f3, fileIds.f6].sort());
  });

  it('a range ending before it starts is a validation error', async () => {
    const res = await h.call(h.manager, 'GET', '/files?dueDateFrom=2026-10-10&dueDateTo=2026-10-09');
    expect(res.status).toBe(400);
  });
});

// receivableTypeSplit: the active portfolio by Alacak Türü, from the same
// snapshot and scope as `total` — the slices add up to it exactly.
describe('portfolio by Alacak Türü (receivableTypeSplit)', () => {
  type Slice = { type: string; activeFileCount: number; totalDebt: string; outstanding: string; outstandingShareBps: number | null };
  type Total = { activeFileCount: number; totalDebt: string; notYetDue: string; overdue: string };
  const summary = async (actor: Harness['manager']): Promise<{ split: Slice[]; total: Total }> => {
    const { redis } = await import('../src/redis.js');
    const cached = await redis.keys('dashboard:v1:*:executive:*');
    if (cached.length > 0) await redis.del(...cached);
    const res = await h.call(actor, 'GET', '/dashboard/executive');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return { split: res.body['receivableTypeSplit'] as Slice[], total: res.body['total'] as Total };
  };
  const addsUp = (split: Slice[], total: Total): void => {
    expect(split.reduce((a, s) => a + s.activeFileCount, 0)).toBe(total.activeFileCount);
    expect(split.reduce((a, s) => a + BigInt(s.totalDebt), 0n)).toBe(BigInt(total.totalDebt));
    expect(split.reduce((a, s) => a + BigInt(s.outstanding), 0n)).toBe(BigInt(total.notYetDue) + BigInt(total.overdue));
  };

  it('the branch manager’s split covers their branch only, Tedavi first, and adds up to their total', async () => {
    // File 3 (1.000,00, nothing paid) becomes an orthodontic treatment.
    await h.prisma.receivableFile.update({ where: { id: fileIds.f3 }, data: { type: 'ORTODONTI' } });
    const { split, total } = await summary(h.manager);
    expect(split.map((s) => s.type)).toEqual(['TEDAVI', 'ORTODONTI']);
    expect(split[1]).toMatchObject({ type: 'ORTODONTI', activeFileCount: 1, totalDebt: '100000', outstanding: '100000' });
    addsUp(split, total);
    const open = BigInt(total.notYetDue) + BigInt(total.overdue);
    expect(split[1]?.outstandingShareBps).toBe(Number((100000n * 10000n) / open));
  });

  it('company-wide (GM / accounting): adds up to the company total, and holds at least the branch’s slices', async () => {
    const branch = await summary(h.manager);
    const all = await summary(h.accounting);
    addsUp(all.split, all.total);
    for (const [i, s] of all.split.entries()) {
      expect(s.activeFileCount).toBeGreaterThanOrEqual(branch.split[i]?.activeFileCount ?? 0);
      expect(BigInt(s.outstanding)).toBeGreaterThanOrEqual(BigInt(branch.split[i]?.outstanding ?? '0'));
    }
  });
});

// The chart's rows link to /files?status=ACTIVE&type=… (web lib/drilldown.ts
// filesByTypeHref): the list holds exactly the active files the slice counts.
describe('Alacak Türü drill-down (/files?status=ACTIVE&type=…)', () => {
  it('each type lists exactly its slice’s active files', async () => {
    await h.prisma.receivableFile.update({ where: { id: fileIds.f3 }, data: { type: 'ORTODONTI' } });
    const { redis } = await import('../src/redis.js');
    const cached = await redis.keys('dashboard:v1:*:executive:*');
    if (cached.length > 0) await redis.del(...cached);
    const summary = await h.call(h.manager, 'GET', '/dashboard/executive');
    const split = summary.body['receivableTypeSplit'] as Array<{ type: string; activeFileCount: number }>;

    for (const slice of split) {
      const res = await h.call(h.manager, 'GET', `/files?status=ACTIVE&type=${slice.type}&pageSize=100`);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const items = res.body['items'] as Array<{ id: string; type: string; status: string }>;
      expect(res.body['total']).toBe(slice.activeFileCount);
      expect(items.every((f) => f.type === slice.type && f.status === 'ACTIVE')).toBe(true);
    }
    const ortho = await h.call(h.manager, 'GET', '/files?status=ACTIVE&type=ORTODONTI');
    expect((ortho.body['items'] as Array<{ id: string }>).map((f) => f.id)).toEqual([fileIds.f3]);
  });

  it('an unknown type is a validation error', async () => {
    expect((await h.call(h.manager, 'GET', '/files?type=TREATMENT')).status).toBe(400);
  });
});
