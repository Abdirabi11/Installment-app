import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { MessageSender, OutboundMessage, SendResult } from '../src/comms/types.js';
import { uniqueTestPhone } from './support/identity.js';

// §17 notifications against live Postgres, with mock transports (recording
// senders) standing in for SMTP / Twilio. What must hold: no consent → no
// message; the İYS gate is respected; a job run twice sends once; provider
// failures are recorded and retried; an open circuit fails fast.
const match = /^DATABASE_URL="?(.*?)"?$/m.exec(readFileSync(fileURLToPath(new URL('../.env', import.meta.url)), 'utf-8'));
if (!match?.[1]) throw new Error('notifications.test.ts requires DATABASE_URL in packages/api/.env');
process.env['DATABASE_URL'] = process.env['TEST_DATABASE_URL'] ?? match[1]; // TEST_DATABASE_URL: run against a separate test database

const TAG = `NOTIF-${Date.now()}`;
let prisma: PrismaClient;
let svc: typeof import('../src/services/notification.service.js');
let CircuitBreakingSender: typeof import('../src/comms/circuitBreaker.js').CircuitBreakingSender;
let branch: { id: string };
let agent: { id: string };
let seq = 0;

type Recorder = MessageSender & { sent: OutboundMessage[]; failNext: number };
const recorder = (channel: 'EMAIL' | 'SMS'): Recorder => {
  const r: Recorder = {
    channel,
    provider: `mock-${channel.toLowerCase()}`,
    sent: [],
    failNext: 0,
    async send(m: OutboundMessage): Promise<SendResult> {
      if (r.failNext > 0) {
        r.failNext -= 1;
        throw new Error(`${channel} provider unavailable`);
      }
      r.sent.push(m);
      return { provider: r.provider, providerMessageId: `${channel}-${r.sent.length}-${randomUUID()}` };
    },
  };
  return r;
};

const deps = (opts: { gate?: boolean; email?: MessageSender; sms?: MessageSender } = {}) => {
  const email = (opts.email ?? recorder('EMAIL')) as Recorder;
  const sms = (opts.sms ?? recorder('SMS')) as Recorder;
  return { email, sms, deps: { senders: { EMAIL: email, SMS: sms }, automatedDebtorSmsEnabled: opts.gate ?? false, now: () => new Date() } };
};

const today = (): Date => {
  const n = new Date();
  return new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate()));
};

const makeCustomer = (o: { consent: boolean; language?: 'TR' | 'EN'; channel?: 'SMS' | 'EMAIL'; email?: string | null }) =>
  prisma.customer.create({
    data: {
      customerNo: `${TAG}-C${++seq}`,
      type: 'INDIVIDUAL',
      fullName: `Test Customer ${seq}`,
      phone: uniqueTestPhone(),
      email: o.email === undefined ? `c${seq}@example.com` : o.email,
      branchId: branch.id,
      communicationConsent: o.consent,
      preferredLanguage: o.language ?? 'TR',
      channelPreference: o.channel ?? 'SMS',
    },
  });

// An ACTIVE file with one installment in the given status, plus a posted
// collection on it (for receipts).
const makeFile = async (customerId: string, installmentStatus: 'DUE_TODAY' | 'OVERDUE' | 'PAID' = 'DUE_TODAY') => {
  const file = await prisma.receivableFile.create({
    data: { fileNo: `${TAG}-F${++seq}`, customerId, branchId: branch.id, type: 'TEDAVI', currency: 'TRY', totalAmount: '300.00', status: 'ACTIVE' },
  });
  const plan = await prisma.installmentPlan.create({
    data: { fileId: file.id, version: 1, planType: 'EQUAL', intervalType: 'MONTHLY', installmentCount: 1, status: 'ACTIVE', activatedAt: new Date() },
  });
  const installment = await prisma.installment.create({
    data: {
      planId: plan.id,
      seq: 1,
      dueDate: installmentStatus === 'OVERDUE' ? new Date(today().getTime() - 5 * 86_400_000) : today(),
      amount: '300.00',
      paidAmount: installmentStatus === 'PAID' ? '300.00' : '0.00',
      status: installmentStatus,
    },
  });
  const collection = await prisma.collection.create({
    data: { receiptNo: `${TAG}-R${++seq}`, fileId: file.id, customerId, amount: '120.50', currency: 'TRY', paidAt: today(), method: 'CASH', createdById: agent.id },
  });
  return { file, installment, collection };
};

const logFor = (key: string) => prisma.notificationDeliveryLog.findUnique({ where: { dedupeKey: key } });

beforeAll(async () => {
  ({ prisma } = await import('../src/db.js'));
  svc = await import('../src/services/notification.service.js');
  ({ CircuitBreakingSender } = await import('../src/comms/circuitBreaker.js'));
  branch = await prisma.branch.create({ data: { code: `${TAG}-B`, name: `${TAG} Branch` } });
  agent = await prisma.user.create({
    data: { email: `${TAG.toLowerCase()}@example.com`, passwordHash: 'x', fullName: 'Notif agent', role: 'COLLECTION_AGENT', branchId: branch.id },
  });
}, 60_000);

afterAll(async () => {
  const customers = (await prisma.customer.findMany({ where: { branchId: branch.id }, select: { id: true } })).map((c) => c.id);
  const files = (await prisma.receivableFile.findMany({ where: { customerId: { in: customers } }, select: { id: true } })).map((f) => f.id);
  const plans = (await prisma.installmentPlan.findMany({ where: { fileId: { in: files } }, select: { id: true } })).map((p) => p.id);
  await prisma.notificationDeliveryLog.deleteMany({ where: { customerId: { in: customers } } });
  await prisma.paymentPromise.deleteMany({ where: { customerId: { in: customers } } });
  await prisma.collection.deleteMany({ where: { fileId: { in: files } } });
  await prisma.installment.deleteMany({ where: { planId: { in: plans } } });
  await prisma.installmentPlan.deleteMany({ where: { id: { in: plans } } });
  await prisma.receivableFile.deleteMany({ where: { id: { in: files } } });
  await prisma.customer.deleteMany({ where: { id: { in: customers } } });
  await prisma.user.delete({ where: { id: agent.id } });
  await prisma.branch.delete({ where: { id: branch.id } });
  await prisma.$disconnect();
}, 60_000);

describe('consent (KVKK)', () => {
  it('an unconsented customer receives nothing — and the decision is recorded, once', async () => {
    const customer = await makeCustomer({ consent: false });
    const { collection } = await makeFile(customer.id);
    const { email, sms, deps: d } = deps();
    const job = { kind: 'collection-receipt' as const, collectionId: collection.id };

    expect(await svc.processNotification(job, d)).toBe('skipped-no-consent');
    expect(await svc.processNotification(job, d)).toBe('duplicate');
    expect(email.sent.length + sms.sent.length).toBe(0);
    expect(await logFor(`receipt-${collection.id}`)).toMatchObject({ status: 'SKIPPED_NO_CONSENT', customerId: customer.id, providerMessageId: null });
  });
});

describe('delivery and idempotency', () => {
  it('a consented customer gets the receipt in their language; the provider id is logged; recipient masked', async () => {
    const customer = await makeCustomer({ consent: true, language: 'EN', channel: 'EMAIL' });
    const { collection } = await makeFile(customer.id);
    const { email, deps: d } = deps();

    expect(await svc.processNotification({ kind: 'collection-receipt', collectionId: collection.id }, d)).toBe('sent');
    expect(email.sent).toHaveLength(1);
    expect(email.sent[0]).toMatchObject({ channel: 'EMAIL', to: customer.email, subject: 'Payment received' });
    expect(email.sent[0]?.text).toContain(collection.receiptNo);
    const log = await logFor(`receipt-${collection.id}`);
    expect(log).toMatchObject({ status: 'SENT', channel: 'EMAIL', language: 'EN', provider: 'mock-email', attempts: 1 });
    expect(log?.providerMessageId).toMatch(/^EMAIL-1-/);
    expect(log?.recipientMasked).not.toContain(customer.email?.split('@')[0]);
  });

  it('a job run twice — one after the other, or at the same moment — sends exactly once', async () => {
    const customer = await makeCustomer({ consent: true });
    const a = await makeFile(customer.id);
    const b = await makeFile(customer.id);
    const { sms, deps: d } = deps();

    const jobA = { kind: 'collection-receipt' as const, collectionId: a.collection.id };
    expect(await svc.processNotification(jobA, d)).toBe('sent');
    expect(await svc.processNotification(jobA, d)).toBe('duplicate');

    const jobB = { kind: 'collection-receipt' as const, collectionId: b.collection.id };
    const outcomes = await Promise.all([svc.processNotification(jobB, d), svc.processNotification(jobB, d), svc.processNotification(jobB, d)]);
    expect(outcomes.filter((o) => o === 'sent')).toHaveLength(1);
    expect(sms.sent).toHaveLength(2); // one per collection
  });

  it('a stale reminder is dropped: the installment was paid after the job was queued', async () => {
    const customer = await makeCustomer({ consent: true });
    const { installment } = await makeFile(customer.id, 'PAID');
    const { email, sms, deps: d } = deps({ gate: true });
    expect(await svc.processNotification({ kind: 'due-reminder', installmentId: installment.id }, d)).toBe('obsolete');
    expect(email.sent.length + sms.sent.length).toBe(0);
    expect(await logFor(`due-${installment.id}`)).toBeNull();
  });
});

describe('İYS legal gate — AUTOMATED_DEBTOR_SMS_ENABLED', () => {
  it('gate off: an automated reminder to an SMS-preferring customer goes by e-mail, never SMS', async () => {
    const customer = await makeCustomer({ consent: true, channel: 'SMS' });
    const { installment } = await makeFile(customer.id, 'DUE_TODAY');
    const { email, sms, deps: d } = deps({ gate: false });
    expect(await svc.processNotification({ kind: 'due-reminder', installmentId: installment.id }, d)).toBe('sent');
    expect(sms.sent).toHaveLength(0);
    expect(email.sent).toHaveLength(1);
  });

  it('gate off and no e-mail address: nothing is sent, recorded as SKIPPED_DISABLED', async () => {
    const customer = await makeCustomer({ consent: true, channel: 'SMS', email: null });
    const { installment } = await makeFile(customer.id, 'OVERDUE');
    const { email, sms, deps: d } = deps({ gate: false });
    expect(await svc.processNotification({ kind: 'overdue-notice', installmentId: installment.id }, d)).toBe('skipped-disabled');
    expect(email.sent.length + sms.sent.length).toBe(0);
    expect((await logFor(`overdue-${installment.id}`))?.status).toBe('SKIPPED_DISABLED');
  });

  it('gate on: the reminder goes by SMS', async () => {
    const customer = await makeCustomer({ consent: true, channel: 'SMS' });
    const { installment } = await makeFile(customer.id, 'OVERDUE');
    const { sms, deps: d } = deps({ gate: true });
    expect(await svc.processNotification({ kind: 'overdue-notice', installmentId: installment.id }, d)).toBe('sent');
    expect(sms.sent).toHaveLength(1);
  });

  it('a receipt is transactional: sent by SMS even with the gate off', async () => {
    const customer = await makeCustomer({ consent: true, channel: 'SMS' });
    const { collection } = await makeFile(customer.id);
    const { sms, deps: d } = deps({ gate: false });
    expect(await svc.processNotification({ kind: 'collection-receipt', collectionId: collection.id }, d)).toBe('sent');
    expect(sms.sent).toHaveLength(1);
  });
});

describe('provider failures and the circuit breaker', () => {
  it('a failed send is recorded and thrown (BullMQ retries); the retry sends it once', async () => {
    const customer = await makeCustomer({ consent: true, channel: 'EMAIL' });
    const { collection } = await makeFile(customer.id);
    const { email, deps: d } = deps();
    email.failNext = 1;
    const job = { kind: 'collection-receipt' as const, collectionId: collection.id };

    await expect(svc.processNotification(job, d)).rejects.toThrow('EMAIL provider unavailable');
    expect(await logFor(`receipt-${collection.id}`)).toMatchObject({ status: 'FAILED', attempts: 1, error: 'EMAIL provider unavailable' });

    expect(await svc.processNotification(job, d)).toBe('sent');
    expect(await logFor(`receipt-${collection.id}`)).toMatchObject({ status: 'SENT', attempts: 2, error: null });
    expect(email.sent).toHaveLength(1);
  });

  it('an outage opens the circuit: later jobs fail fast without touching the provider, and recover after the cool-off', async () => {
    let now = Date.now();
    const provider = recorder('SMS');
    provider.failNext = 99;
    const calls = (): number => 99 - provider.failNext + provider.sent.length;
    const breaker = new CircuitBreakingSender(provider, { failureThreshold: 2, openMs: 30_000, now: () => now });
    const { deps: d } = deps({ sms: breaker, gate: true });

    const customer = await makeCustomer({ consent: true, channel: 'SMS' });
    const collections = await Promise.all([1, 2, 3, 4].map(() => makeFile(customer.id)));
    const job = (i: number) => ({ kind: 'collection-receipt' as const, collectionId: collections[i]?.collection.id as string });

    await expect(svc.processNotification(job(0), d)).rejects.toThrow('SMS provider unavailable');
    await expect(svc.processNotification(job(1), d)).rejects.toThrow('SMS provider unavailable');
    expect(breaker.state).toBe('OPEN');
    expect(calls()).toBe(2);

    // Open: fails immediately, provider untouched, the failure is on record.
    const started = Date.now();
    await expect(svc.processNotification(job(2), d)).rejects.toThrow(/Circuit open/);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(calls()).toBe(2);
    expect((await logFor(`receipt-${collections[2]?.collection.id}`))?.error).toMatch(/Circuit open/);

    // Provider back; after the cool-off the trial succeeds and the backlog drains.
    provider.failNext = 0;
    now += 30_000;
    expect(await svc.processNotification(job(2), d)).toBe('sent');
    expect(breaker.state).toBe('CLOSED');
    expect(await svc.processNotification(job(3), d)).toBe('sent');
    expect(await svc.processNotification(job(0), d)).toBe('sent');
    expect(provider.sent).toHaveLength(3);
  });
});

describe('notification-dispatch', () => {
  it('enqueues due-today, overdue and promise-today messages with their dedupe key as job id — and skips ones already done', async () => {
    const customer = await makeCustomer({ consent: true });
    const due = await makeFile(customer.id, 'DUE_TODAY');
    const overdue = await makeFile(customer.id, 'OVERDUE');
    const paid = await makeFile(customer.id, 'PAID');
    const promise = await prisma.paymentPromise.create({
      data: { customerId: customer.id, fileId: due.file.id, promisedAt: today(), amount: '50.00', currency: 'TRY', interviewAt: today(), channel: 'PHONE', ownerId: agent.id },
    });

    const enqueued: Array<{ jobId: string; kind: string }> = [];
    await svc.dispatchDueNotifications(
      { year: today().getUTCFullYear(), month: today().getUTCMonth() + 1, day: today().getUTCDate() },
      async (job, jobId) => {
        enqueued.push({ jobId, kind: job.kind });
      },
    );
    const ids = enqueued.map((e) => e.jobId);
    expect(ids).toContain(`due-${due.installment.id}`);
    expect(ids).toContain(`overdue-${overdue.installment.id}`);
    // Per promise and day (§23 edit moves the reminder with the promise).
    expect(ids).toContain(`promise-${promise.id}-${today().toISOString().slice(0, 10)}`);
    expect(ids).not.toContain(`due-${paid.installment.id}`);
    expect(ids.every((id) => !id.includes(':'))).toBe(true); // BullMQ rejects ':' in job ids

    const { deps: d } = deps({ gate: true });
    expect(await svc.processNotification({ kind: 'due-reminder', installmentId: due.installment.id }, d)).toBe('sent');
    const again: string[] = [];
    await svc.dispatchDueNotifications(
      { year: today().getUTCFullYear(), month: today().getUTCMonth() + 1, day: today().getUTCDate() },
      async (_job, jobId) => {
        again.push(jobId);
      },
    );
    expect(again).not.toContain(`due-${due.installment.id}`);
    expect(again).toContain(`overdue-${overdue.installment.id}`);
  });
});
