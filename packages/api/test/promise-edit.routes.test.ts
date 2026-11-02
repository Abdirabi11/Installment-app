import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createActiveFile, day, post, setupHarness, type Actor, type ActiveFile, type Harness, type Json, type Res } from './support/moneyHarness.js';

// Ödeme sözü düzenleme (spec §23, §34, §36, §39; client 2026-11-01), through
// the real routes. Editable: Söz Tarihi, Söz Verilen Tutar, Görüşme Tarihi,
// Görüşme Kanalı, Sorumlu Personel, Açıklama — never Müşteri, never the
// status (KEPT / PARTIALLY_KEPT / BROKEN are the system's alone).

let h: Harness;
let otherManager: Actor;

const PLAN = { planType: 'EQUAL' as const, count: 3, intervalType: 'MONTHLY' as const, firstDueDate: day(10) };
const isoDay = (d: { year: number; month: number; day: number }): string =>
  `${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`;

beforeAll(async () => {
  h = await setupHarness('PROMEDIT');
  otherManager = await h.makeUser('BRANCH_MANAGER', 'bm-other', [], 'other');
}, 60_000);

beforeEach(async () => {
  await h.freshCustomer();
  await h.resetRateLimits();
});

afterAll(async () => {
  await h.prisma.paymentPromise.deleteMany({ where: { customer: { branchId: h.branch.id } } });
  await h.close();
}, 60_000);

type PromiseJson = Json & { id: string; updatedAt: string; status: string; amount: string; promisedAt: string; edited: boolean; ownerId: string };

const newPromise = async (file: ActiveFile, over: Record<string, unknown> = {}): Promise<PromiseJson> => {
  const res = await h.call(h.agent, 'POST', '/promises', {
    customerId: h.customer.id,
    fileId: file.fileId,
    interviewAt: day(0),
    promisedAt: day(5),
    amount: '10000',
    currency: 'TRY',
    channel: 'PHONE',
    note: 'Maaş yatınca ödeyecek',
    ...over,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as PromiseJson;
};

const edit = (actor: Actor, p: { id: string; updatedAt: string }, body: Record<string, unknown>): Promise<Res> =>
  h.call(actor, 'PATCH', `/promises/${p.id}`, { updatedAt: p.updatedAt, editReason: 'Müşteri yeni tarih verdi', ...body });

const row = (id: string) => h.prisma.paymentPromise.findUniqueOrThrow({ where: { id } });
const audits = (id: string, action: string) => h.prisma.auditLog.findMany({ where: { entityType: 'PaymentPromise', entityId: id, action }, orderBy: { id: 'asc' } });

describe('who may edit (§34 "Ödeme sözü alma")', () => {
  it.each(['agent', 'manager', 'gm'] as const)('%s edits a PENDING promise in scope', async (who) => {
    const file = await createActiveFile(h, '90000', PLAN);
    const p = await newPromise(file);
    const res = await edit(h[who], p, { promisedAt: day(8), amount: '15000', channel: 'WHATSAPP' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ status: 'PENDING', amount: '15000', channel: 'WHATSAPP', edited: true });
    expect((await row(p.id)).promisedAt.toISOString().slice(0, 10)).toBe(isoDay(day(8)));
  });

  // Muhasebe reads promises but does not take, edit or cancel them (§34;
  // client 2026-11-02).
  it('accounting: 403 on edit and on cancel, nothing changed', async () => {
    const file = await createActiveFile(h, '90000', PLAN);
    const p = await newPromise(file);
    const res = await edit(h.accounting, p, { amount: '5000' });
    expect(res.status).toBe(403);
    expect(res.body.error?.code).toBe('ROLE_NOT_ELIGIBLE');
    const cancel = await h.call(h.accounting, 'PATCH', `/promises/${p.id}`, { status: 'CANCELLED', note: 'Müşteri vazgeçti' });
    expect(cancel.status).toBe(403);
    const after = await row(p.id);
    expect(after.amount.toString()).toBe('100');
    expect(after.status).toBe('PENDING');
  });

  it('a branch manager of another branch: 404, nothing changed', async () => {
    const file = await createActiveFile(h, '90000', PLAN);
    const p = await newPromise(file);
    const res = await edit(otherManager, p, { amount: '5000' });
    expect([403, 404]).toContain(res.status);
    expect((await row(p.id)).amount.toString()).toBe('100');
  });
});

describe('what may be edited', () => {
  it('a settled (cancelled) promise → 409 PROMISE_NOT_EDITABLE with the Turkish message', async () => {
    const file = await createActiveFile(h, '90000', PLAN);
    const p = await newPromise(file);
    expect((await h.call(h.agent, 'PATCH', `/promises/${p.id}`, { status: 'CANCELLED', note: 'Müşteri vazgeçti' })).status).toBe(200);
    const res = await edit(h.agent, { id: p.id, updatedAt: (await row(p.id)).updatedAt.toISOString() }, { amount: '5000' });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: 'PROMISE_NOT_EDITABLE', message: 'Sonuçlanmış söz düzenlenemez, yeni söz oluşturun' });
  });

  it('an evaluated (BROKEN) promise, and a PENDING one whose date has passed (evaluation due) → 409', async () => {
    const { evaluatePromises } = await import('../src/services/promise.service.js');
    const file = await createActiveFile(h, '90000', PLAN);
    const due = await newPromise(file, { interviewAt: day(-3), promisedAt: day(-1) });
    const before = await edit(h.agent, due, { amount: '5000' });
    expect(before.status).toBe(409);
    expect(before.body.error?.code).toBe('PROMISE_NOT_EDITABLE');
    await evaluatePromises(day(0), new Date(), { trigger: 'SWEEP', customerId: h.customer.id });
    expect((await row(due.id)).status).toBe('BROKEN');
    const after = await edit(h.agent, { id: due.id, updatedAt: (await row(due.id)).updatedAt.toISOString() }, { amount: '5000' });
    expect(after.status).toBe(409);
  });

  it('validation → 400: past Söz Tarihi, future Görüşme Tarihi, Görüşme Tarihi moved later, amount above the open balance, zero amount, short reason, nothing changed', async () => {
    const file = await createActiveFile(h, '90000', PLAN);
    const p = await newPromise(file, { interviewAt: day(-2) });
    const code = async (body: Record<string, unknown>) => {
      const res = await edit(h.agent, p, body);
      expect(res.status, JSON.stringify(res.body)).toBe(400);
      return res.body.error?.code;
    };
    expect(await code({ promisedAt: day(-1) })).toBe('PROMISE_DATE_IN_PAST');
    expect(await code({ interviewAt: day(1) })).toBe('INTERVIEW_DATE_IN_FUTURE');
    expect(await code({ interviewAt: day(-1) })).toBe('INTERVIEW_DATE_MOVED_LATER');
    expect(await code({ amount: '90001' })).toBe('PROMISE_AMOUNT_EXCEEDS_BALANCE');
    expect(await code({ amount: '0' })).toBe('VALIDATION_ERROR');
    expect(await code({ amount: '5000', editReason: 'kısa' })).toBe('VALIDATION_ERROR');
    expect(await code({ customerId: h.customer.id })).toBe('VALIDATION_ERROR'); // Müşteri is not editable
    expect(await code({ status: 'BROKEN' })).toBe('VALIDATION_ERROR'); // nor the status
    expect(await code({ amount: '10000' })).toBe('NOTHING_TO_CHANGE');
    // Görüşme Tarihi moved EARLIER is fine; the amount may equal the balance.
    expect((await edit(h.agent, p, { interviewAt: day(-4), amount: '90000' })).status).toBe(200);
  });

  it('Sorumlu Personel: an active user who sees the customer; another branch’s manager → 400 OWNER_NOT_ELIGIBLE', async () => {
    const file = await createActiveFile(h, '90000', PLAN);
    const p = await newPromise(file);
    const bad = await edit(h.agent, p, { ownerId: otherManager.id });
    expect(bad.status).toBe(400);
    expect(bad.body.error?.code).toBe('OWNER_NOT_ELIGIBLE');
    const ok = await edit(h.agent, p, { ownerId: h.manager.id });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body['ownerId']).toBe(h.manager.id);
  });

  it('a stale updatedAt → 409 PROMISE_CHANGED (optimistic concurrency)', async () => {
    const file = await createActiveFile(h, '90000', PLAN);
    const p = await newPromise(file);
    expect((await edit(h.agent, p, { amount: '12000' })).status).toBe(200);
    const stale = await edit(h.manager, p, { amount: '13000' });
    expect(stale.status).toBe(409);
    expect(stale.body.error?.code).toBe('PROMISE_CHANGED');
    expect((await row(p.id)).amount.toString()).toBe('120');
  });
});

describe('the automatic check (§23) follows the new date', () => {
  it('moved from today to a later day: the old day’s evaluation leaves it PENDING; the new day’s judges it, counting a payment received before the edit', async () => {
    const { evaluatePromises } = await import('../src/services/promise.service.js');
    const file = await createActiveFile(h, '90000', PLAN);
    const p = await newPromise(file, { promisedAt: day(0) });
    expect((await post(h, h.agent, file.fileId, { amount: '10000' })).status).toBe(201);
    expect((await edit(h.agent, p, { promisedAt: day(3) })).status).toBe(200);

    await evaluatePromises(day(0), new Date(), { trigger: 'SWEEP', customerId: h.customer.id });
    await evaluatePromises(day(0), new Date(), { trigger: 'COLLECTION', customerId: h.customer.id });
    expect((await row(p.id)).status).toBe('PENDING');

    // The sweep the day after the new Söz Tarihi.
    await evaluatePromises(day(4), new Date(), { trigger: 'SWEEP', customerId: h.customer.id });
    const judged = await row(p.id);
    expect(judged.status).toBe('KEPT');
    expect(judged.keptAmount.toString()).toBe('100');
  });

  it('an evaluation that read the promise before an edit does not settle it on the old date (compare-and-swap)', async () => {
    const file = await createActiveFile(h, '90000', PLAN);
    const p = await newPromise(file, { promisedAt: day(0) });
    const seen = await row(p.id);
    expect((await edit(h.agent, p, { promisedAt: day(4) })).status).toBe(200);
    // What the evaluator does after its read: a CAS on the read values.
    const settled = await h.prisma.paymentPromise.updateMany({
      where: { id: p.id, status: 'PENDING', promisedAt: seen.promisedAt, updatedAt: seen.updatedAt },
      data: { status: 'BROKEN' },
    });
    expect(settled.count).toBe(0);
    expect((await row(p.id)).status).toBe('PENDING');
  });

  it('an edit never creates or counts a broken promise (§4, §28)', async () => {
    const file = await createActiveFile(h, '90000', PLAN);
    const p = await newPromise(file);
    const broken = () => h.prisma.paymentPromise.count({ where: { customerId: h.customer.id, status: 'BROKEN' } });
    const before = await broken();
    expect((await edit(h.agent, p, { amount: '1', promisedAt: day(1) })).status).toBe(200);
    expect(await broken()).toBe(before);
    expect((await row(p.id)).status).toBe('PENDING');
    expect(await h.prisma.domainEventLog.count({ where: { aggregateId: p.id, eventType: 'PromiseBroken' } })).toBe(0);
  });
});

describe('§39 reminder follows the new date', () => {
  it('the reminder queued for the old day is removed; a stale one drops itself; the new day is reminded under its own key', async () => {
    const { notificationQueue } = await import('../src/jobs/queues.js');
    const svc = await import('../src/services/notification.service.js');
    const file = await createActiveFile(h, '90000', PLAN);
    const p = await newPromise(file, { promisedAt: day(0) });
    const oldKey = `promise-${p.id}-${isoDay(day(0))}`;
    await notificationQueue.add('promise-reminder', { kind: 'promise-reminder', promiseId: p.id, date: isoDay(day(0)) }, { jobId: oldKey, delay: 3_600_000 });
    expect(await notificationQueue.getJob(oldKey)).toBeDefined();

    expect((await edit(h.agent, p, { promisedAt: day(2) })).status).toBe(200);
    expect(await notificationQueue.getJob(oldKey)).toBeUndefined();

    const deps = {
      now: () => new Date(),
      senders: {
        SMS: { provider: 'test', send: async () => { throw new Error('must not send'); } },
        EMAIL: { provider: 'test', send: async () => { throw new Error('must not send'); } },
      },
      automatedDebtorSmsEnabled: true,
    };
    expect(await svc.processNotification({ kind: 'promise-reminder', promiseId: p.id, date: isoDay(day(0)) }, deps as unknown as Parameters<typeof svc.processNotification>[1])).toBe('obsolete');

    const enqueued: string[] = [];
    await svc.dispatchDueNotifications(day(2), async (_job, jobId) => {
      enqueued.push(jobId);
    });
    expect(enqueued).toContain(`promise-${p.id}-${isoDay(day(2))}`);
  });
});

describe('§36 audit and history', () => {
  it('one promise.edit row with ONLY the changed fields (old → new), customer and file, the reason, IP and device', async () => {
    const file = await createActiveFile(h, '90000', PLAN);
    const p = await newPromise(file);
    const res = await edit(h.agent, p, { amount: '20000', note: 'İki taksit birden', channel: 'PHONE', promisedAt: day(5), editReason: 'Müşteri tutarı artırdı' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const [rowAudit] = await audits(p.id, 'promise.edit');
    expect(rowAudit?.oldValue).toEqual({ amount: '10000', note: 'Maaş yatınca ödeyecek' });
    expect(rowAudit?.newValue).toEqual({ amount: '20000', note: 'İki taksit birden', customerId: h.customer.id, fileId: file.fileId });
    expect(rowAudit).toMatchObject({ userId: h.agent.id, note: 'Müşteri tutarı artırdı' });
    expect(rowAudit?.ip).not.toBeNull();
    expect(rowAudit?.userAgent).not.toBeNull();
  });

  it('cancelling stores its reason the same way; history lists who, when, what, why', async () => {
    const file = await createActiveFile(h, '90000', PLAN);
    const p = await newPromise(file);
    const edited = await edit(h.agent, p, { amount: '11000' });
    expect(edited.status).toBe(200);
    expect((await h.call(h.manager, 'PATCH', `/promises/${p.id}`, { status: 'CANCELLED', note: 'Müşteri sözünü geri aldı' })).status).toBe(200);
    const [cancel] = await audits(p.id, 'promise.cancel');
    expect(cancel).toMatchObject({ userId: h.manager.id, note: 'Müşteri sözünü geri aldı' });
    expect(cancel?.oldValue).toMatchObject({ status: 'PENDING', note: 'Maaş yatınca ödeyecek' });
    expect(cancel?.newValue).toMatchObject({ status: 'CANCELLED', note: 'Müşteri sözünü geri aldı', customerId: h.customer.id });

    const history = await h.call(h.agent, 'GET', `/promises/${p.id}/history`);
    expect(history.status).toBe(200);
    const items = history.body['items'] as Array<{ action: string; reason: string; changes: Array<{ field: string; old: string; new: string }>; user: { id: string } }>;
    expect(items.map((i) => i.action)).toEqual(['promise.cancel', 'promise.edit']);
    expect(items[1]).toMatchObject({ reason: 'Müşteri yeni tarih verdi', user: { id: h.agent.id }, changes: [{ field: 'amount', old: '10000', new: '11000' }] });

    const list = await h.call(h.agent, 'GET', `/promises?customerId=${h.customer.id}`);
    expect((list.body['items'] as Array<{ id: string; edited: boolean }>).find((i) => i.id === p.id)?.edited).toBe(true);
  });
});
