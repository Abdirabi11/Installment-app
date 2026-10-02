import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createActiveFile, day, post, setupHarness, type Actor, type Harness } from './support/moneyHarness.js';

// branchId / dateFrom / dateTo on the five main lists. Two isolated
// branches (A and B), each with a customer, file, payment, promise and task
// made through the real API. ACCOUNTING (all branches) narrows by branch
// and day; a branch manager can only ever narrow inside their own branch.
let A: Harness;
let B: Harness;

type Branch = { h: Harness; customerId: string; customerNo: string; fileId: string; collectionId: string; promiseId: string; taskId: string };
let a: Branch;
let b: Branch;

const ymd = (d: { year: number; month: number; day: number }): string =>
  `${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`;
// createdAt / openedAt are filtered by İstanbul calendar day.
const istanbulDay = (offset = 0): string => new Date(Date.now() + 3 * 3_600_000 + offset * 86_400_000).toISOString().slice(0, 10);

const build = async (h: Harness): Promise<Branch> => {
  const { fileId } = await createActiveFile(h, '100000', {
    planType: 'CUSTOM',
    count: 1,
    intervalType: 'MONTHLY',
    firstDueDate: day(10),
    customLines: [{ dueDate: day(10), amount: '100000' }],
  });
  const paid = await post(h, h.agent, fileId, { amount: '20000' });
  expect(paid.status, JSON.stringify(paid.body)).toBe(201);
  const promise = await h.call(h.agent, 'POST', '/promises', {
    customerId: h.customer.id,
    fileId,
    interviewAt: day(0),
    promisedAt: day(5),
    amount: '30000',
    currency: 'TRY',
    channel: 'PHONE',
  });
  expect(promise.status, JSON.stringify(promise.body)).toBe(201);
  const task = await h.call(h.agent, 'POST', '/tasks', { customerId: h.customer.id, fileId, type: 'OVERDUE_CALL', dueDate: day(7), ownerId: h.agent.id });
  expect(task.status, JSON.stringify(task.body)).toBe(201);
  const customer = await h.prisma.customer.findUniqueOrThrow({ where: { id: h.customer.id } });
  return {
    h,
    customerId: customer.id,
    customerNo: customer.customerNo,
    fileId,
    collectionId: paid.body['id'] as string,
    promiseId: promise.body['id'] as string,
    taskId: task.body['id'] as string,
  };
};

beforeAll(async () => {
  A = await setupHarness('LFA');
  B = await setupHarness('LFB');
  a = await build(A);
  b = await build(B);
}, 180_000);

afterAll(async () => {
  // The harness removes customers, files and money; promises and tasks are this suite's own.
  const customerIds = [a?.customerId, b?.customerId].filter((x): x is string => typeof x === 'string');
  await A.prisma.collectionTask.deleteMany({ where: { customerId: { in: customerIds } } });
  await A.prisma.paymentPromise.deleteMany({ where: { customerId: { in: customerIds } } });
  await A.close();
  await B.close();
}, 60_000);

const ids = async (actor: Actor, path: string): Promise<string[]> => {
  const res = await A.call(actor, 'GET', path);
  expect(res.status, `${path} ${JSON.stringify(res.body)}`).toBe(200);
  return (res.body['items'] as Array<{ id: string }>).map((i) => i.id);
};

// Each list, the record a branch owns on it, and a query that isolates
// that branch's own rows from everything else in the database.
const lists = (x: Branch, branchId: string) => [
  { name: 'customers', path: `/customers?q=${x.customerNo}&branchId=${branchId}`, id: x.customerId },
  { name: 'files', path: `/files?customerId=${x.customerId}&branchId=${branchId}`, id: x.fileId },
  { name: 'collections', path: `/collections?customerId=${x.customerId}&branchId=${branchId}`, id: x.collectionId },
  { name: 'promises', path: `/promises?customerId=${x.customerId}&branchId=${branchId}`, id: x.promiseId },
  { name: 'tasks', path: `/tasks?customerId=${x.customerId}&branchId=${branchId}`, id: x.taskId },
];

describe('branchId', () => {
  it('ACCOUNTING sees a branch’s records under its own branchId and none under another', async () => {
    for (const l of lists(b, B.branch.id)) expect(await ids(A.accounting, l.path), l.name).toContain(l.id);
    for (const l of lists(b, A.branch.id)) expect(await ids(A.accounting, l.path), l.name).not.toContain(l.id);
  });

  it('a branch manager cannot read another branch by passing its branchId (§13.1)', async () => {
    for (const l of lists(b, B.branch.id)) {
      expect(await ids(A.manager, l.path), l.name).toEqual([]);
    }
    // …while their own branch still works with and without the filter.
    for (const l of lists(a, A.branch.id)) expect(await ids(A.manager, l.path), l.name).toContain(l.id);
  });
});

describe('dateFrom / dateTo (whole days, inclusive)', () => {
  // Each list's date: customers createdAt and files openedAt (today, İstanbul);
  // collections paidAt (today); promises promisedAt (+5); tasks dueDate (+7).
  const cases = () => [
    { name: 'customers', base: `/customers?q=${a.customerNo}`, id: a.customerId, on: istanbulDay(0), before: istanbulDay(-1), after: istanbulDay(1) },
    { name: 'files', base: `/files?customerId=${a.customerId}`, id: a.fileId, on: istanbulDay(0), before: istanbulDay(-1), after: istanbulDay(1) },
    { name: 'collections', base: `/collections?customerId=${a.customerId}`, id: a.collectionId, on: ymd(day(0)), before: ymd(day(-1)), after: ymd(day(1)) },
    { name: 'promises', base: `/promises?customerId=${a.customerId}`, id: a.promiseId, on: ymd(day(5)), before: ymd(day(4)), after: ymd(day(6)) },
    { name: 'tasks', base: `/tasks?customerId=${a.customerId}`, id: a.taskId, on: ymd(day(7)), before: ymd(day(6)), after: ymd(day(8)) },
  ];

  it('a one-day range on the record’s own date includes it', async () => {
    for (const c of cases()) expect(await ids(A.accounting, `${c.base}&dateFrom=${c.on}&dateTo=${c.on}`), c.name).toContain(c.id);
  });

  it('a range ending the day before, or starting the day after, excludes it', async () => {
    for (const c of cases()) {
      expect(await ids(A.accounting, `${c.base}&dateTo=${c.before}`), `${c.name} dateTo`).not.toContain(c.id);
      expect(await ids(A.accounting, `${c.base}&dateFrom=${c.after}`), `${c.name} dateFrom`).not.toContain(c.id);
    }
  });

  it('open-ended ranges work on either side', async () => {
    for (const c of cases()) {
      expect(await ids(A.accounting, `${c.base}&dateFrom=${c.on}`), c.name).toContain(c.id);
      expect(await ids(A.accounting, `${c.base}&dateTo=${c.on}`), c.name).toContain(c.id);
    }
  });

  it('rejects a reversed range, an impossible date and a bad branchId on every list', async () => {
    for (const base of ['/customers', '/files', '/collections', '/promises', '/tasks']) {
      for (const bad of ['dateFrom=2026-10-05&dateTo=2026-10-01', 'dateFrom=2026-02-30', 'dateTo=02.10.2026', 'branchId=not-a-uuid']) {
        expect((await A.call(A.accounting, 'GET', `${base}?${bad}`)).status, `${base}?${bad}`).toBe(400);
      }
    }
  });
});
