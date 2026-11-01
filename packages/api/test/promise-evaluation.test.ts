import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createActiveFile, day, post, setupHarness, type ActiveFile, type Harness, type Json } from './support/moneyHarness.js';

// §23 "Sistem söz tarihinde tahsilat olup olmadığını otomatik kontrol
// etmelidir": the customer has the whole Söz Tarihi to pay. The nightly
// sweep (00:20 İstanbul) judges only promises whose day has ENDED; the
// re-check after a collection may settle one due today early, but only as
// KEPT — never BROKEN or PARTIALLY_KEPT on the promised day itself.

let h: Harness;
let svc: typeof import('../src/services/promise.service.js');

const PLAN = { planType: 'EQUAL' as const, count: 3, intervalType: 'MONTHLY' as const, firstDueDate: day(10) };
const isoDay = (d: { year: number; month: number; day: number }): string =>
  `${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`;

beforeAll(async () => {
  h = await setupHarness('PROMEVAL');
  svc = await import('../src/services/promise.service.js');
}, 60_000);

beforeEach(async () => {
  await h.freshCustomer();
  await h.resetRateLimits();
});

afterAll(async () => {
  await h.prisma.paymentPromise.deleteMany({ where: { customer: { branchId: h.branch.id } } });
  await h.close();
}, 60_000);

type PromiseJson = Json & { id: string; updatedAt: string };

const promiseDueToday = async (file: ActiveFile, amount = '10000'): Promise<PromiseJson> => {
  const res = await h.call(h.agent, 'POST', '/promises', {
    customerId: h.customer.id,
    fileId: file.fileId,
    interviewAt: day(0),
    promisedAt: day(0),
    amount,
    currency: 'TRY',
    channel: 'PHONE',
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as PromiseJson;
};

const statusOf = async (id: string): Promise<string> => (await h.prisma.paymentPromise.findUniqueOrThrow({ where: { id } })).status;
const sweep = (on: { year: number; month: number; day: number }) => svc.evaluatePromises(on, new Date(), { trigger: 'SWEEP', customerId: h.customer.id });
const recheck = (on: { year: number; month: number; day: number }) => svc.evaluatePromises(on, new Date(), { trigger: 'COLLECTION', customerId: h.customer.id });
const brokenEvents = (id: string) => h.prisma.domainEventLog.count({ where: { aggregateId: id, eventType: 'PromiseBroken' } });

describe('promise evaluation timing (§23)', () => {
  it('due today + today’s sweep → still PENDING, and its "Ödeme sözü bugün" reminder is still dispatched today (§39)', async () => {
    const file = await createActiveFile(h, '90000', PLAN);
    const p = await promiseDueToday(file);
    await sweep(day(0));
    expect(await statusOf(p.id)).toBe('PENDING');
    expect(await brokenEvents(p.id)).toBe(0);

    const notifications = await import('../src/services/notification.service.js');
    const jobIds: string[] = [];
    await notifications.dispatchDueNotifications(day(0), async (_job, jobId) => {
      jobIds.push(jobId);
    });
    expect(jobIds).toContain(`promise-${p.id}-${isoDay(day(0))}`);
  });

  it('no payment: the next day’s sweep → BROKEN, and only then the PromiseBroken event ("Ödeme sözü tutulmadı")', async () => {
    const file = await createActiveFile(h, '90000', PLAN);
    const p = await promiseDueToday(file);
    await recheck(day(0));
    expect(await statusOf(p.id)).toBe('PENDING');
    await sweep(day(1));
    expect(await statusOf(p.id)).toBe('BROKEN');
    expect(await brokenEvents(p.id)).toBe(1);
  });

  it('a partial payment today: the re-check leaves it PENDING; the next day’s sweep → PARTIALLY_KEPT', async () => {
    const file = await createActiveFile(h, '90000', PLAN);
    const p = await promiseDueToday(file);
    expect((await post(h, h.agent, file.fileId, { amount: '4000' })).status).toBe(201);
    await recheck(day(0));
    expect(await statusOf(p.id)).toBe('PENDING');
    await sweep(day(1));
    const row = await h.prisma.paymentPromise.findUniqueOrThrow({ where: { id: p.id } });
    expect(row.status).toBe('PARTIALLY_KEPT');
    expect(row.keptAmount.toString()).toBe('40');
  });

  it('the full amount today → KEPT today through the collection re-check (early success)', async () => {
    const file = await createActiveFile(h, '90000', PLAN);
    const p = await promiseDueToday(file);
    expect((await post(h, h.agent, file.fileId, { amount: '10000' })).status).toBe(201);
    await recheck(day(0));
    const row = await h.prisma.paymentPromise.findUniqueOrThrow({ where: { id: p.id } });
    expect(row.status).toBe('KEPT');
    expect(row.keptAmount.toString()).toBe('100');
  });

  it('a promise edited from today to tomorrow is not evaluated today — neither by the sweep nor the re-check — and is judged the day after tomorrow', async () => {
    const file = await createActiveFile(h, '90000', PLAN);
    const p = await promiseDueToday(file);
    const moved = await h.call(h.agent, 'PATCH', `/promises/${p.id}`, { updatedAt: p.updatedAt, editReason: 'Müşteri yarın ödeyecek', promisedAt: day(1) });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    await sweep(day(0));
    await recheck(day(0));
    expect(await statusOf(p.id)).toBe('PENDING');
    await sweep(day(1));
    expect(await statusOf(p.id)).toBe('PENDING');
    await sweep(day(2));
    expect(await statusOf(p.id)).toBe('BROKEN');
  });

  it('a promise whose day has ended is still judged by the collection re-check (catch-up)', async () => {
    const file = await createActiveFile(h, '90000', PLAN);
    const res = await h.call(h.agent, 'POST', '/promises', {
      customerId: h.customer.id,
      fileId: file.fileId,
      interviewAt: day(-3),
      promisedAt: day(-1),
      amount: '10000',
      currency: 'TRY',
      channel: 'PHONE',
    });
    expect(res.status).toBe(201);
    await recheck(day(0));
    expect(await statusOf(res.body['id'] as string)).toBe('BROKEN');
  });
});
