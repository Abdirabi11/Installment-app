import type { LocalDate } from '@alacak-takip/domain';
import { Prisma } from '@prisma/client';

import { maskRecipient } from '../comms/mask.js';
import { isAutomatedCollectionMessage, renderTemplate, type Language, type TemplateName } from '../comms/templates.js';
import type { Channel, MessageSender } from '../comms/types.js';
import { prisma } from '../db.js';
import type { NotificationJob } from '../jobs/queues.js';
import { istanbulDate, localDateToJsDate, toLocalDate } from './localDate.util.js';
import { decimalToMinorUnits } from './money.util.js';

// ══════════ §17 notifications ══════════
// One BullMQ job per logical message (NotificationJob). processNotification
// is its body and is safe to run any number of times: the delivery log's
// unique dedupeKey records the outcome, and a message that was sent — or
// deliberately not sent — is never processed again.

export type NotificationDeps = {
  senders: Record<Channel, MessageSender>;
  automatedDebtorSmsEnabled: boolean;
  now: () => Date;
};

export type NotificationOutcome =
  | 'sent'
  | 'duplicate'
  | 'obsolete'
  | 'skipped-no-consent'
  | 'skipped-disabled'
  | 'skipped-no-address';

// Also the BullMQ jobId, so no ':' (BullMQ rejects it in custom ids).
export const dedupeKeyFor = (job: NotificationJob): string => {
  switch (job.kind) {
    case 'collection-receipt':
      return `receipt-${job.collectionId}`;
    case 'due-reminder':
      return `due-${job.installmentId}`;
    case 'overdue-notice':
      return `overdue-${job.installmentId}`;
    case 'promise-reminder':
      // Per promise AND day: a promise moved to another day (§23 edit) is
      // reminded again on its new day.
      return `promise-${job.promiseId}-${job.date}`;
  }
};

type Recipient = {
  id: string;
  fullName: string;
  phone: string;
  email: string | null;
  communicationConsent: boolean;
  preferredLanguage: Language;
  channelPreference: Channel;
};

type Context = {
  template: TemplateName;
  customer: Recipient;
  vars: { amountMinor: bigint; currency: string; date: LocalDate; fileNo: string; receiptNo?: string };
};

const customerSelect = {
  id: true,
  fullName: true,
  phone: true,
  email: true,
  communicationConsent: true,
  preferredLanguage: true,
  channelPreference: true,
} as const satisfies Prisma.CustomerSelect;

// Re-read at send time: a reminder queued an hour ago is dropped if the
// installment has been paid since. null = no longer applicable ("obsolete").
const loadContext = async (job: NotificationJob, today: LocalDate): Promise<Context | null> => {
  switch (job.kind) {
    case 'collection-receipt': {
      const c = await prisma.collection.findUnique({
        where: { id: job.collectionId },
        include: { file: { select: { fileNo: true, customer: { select: customerSelect } } } },
      });
      // No receipt for a cancelled payment, or for money moved out of an
      // advance (no new cash arrived — §9).
      if (!c || c.cancelledAt || c.fundedByAdvanceId) return null;
      return {
        template: 'COLLECTION_RECEIPT',
        customer: c.file.customer,
        vars: { amountMinor: decimalToMinorUnits(c.amount), currency: c.currency, date: toLocalDate(c.paidAt), fileNo: c.file.fileNo, receiptNo: c.receiptNo },
      };
    }
    case 'due-reminder':
    case 'overdue-notice': {
      const i = await prisma.installment.findUnique({
        where: { id: job.installmentId },
        include: { plan: { select: { status: true, file: { select: { fileNo: true, currency: true, status: true, customer: { select: customerSelect } } } } } },
      });
      if (!i || i.plan.status !== 'ACTIVE' || i.plan.file.status !== 'ACTIVE') return null;
      const stillApplies = job.kind === 'due-reminder' ? i.status === 'DUE_TODAY' : i.status === 'OVERDUE' || i.status === 'PARTIAL_OVERDUE';
      if (!stillApplies) return null;
      return {
        template: job.kind === 'due-reminder' ? 'DUE_REMINDER' : 'OVERDUE_NOTICE',
        customer: i.plan.file.customer,
        vars: {
          amountMinor: decimalToMinorUnits(i.amount) - decimalToMinorUnits(i.paidAmount),
          currency: i.plan.file.currency,
          // §8.1: a carried remainder is owed on the date it moved to.
          date: toLocalDate(i.carriedDueDate ?? i.dueDate),
          fileNo: i.plan.file.fileNo,
        },
      };
    }
    case 'promise-reminder': {
      const p = await prisma.paymentPromise.findUnique({ where: { id: job.promiseId }, include: { customer: { select: customerSelect } } });
      if (!p || p.status !== 'PENDING') return null;
      const promised = toLocalDate(p.promisedAt);
      if (promised.year !== today.year || promised.month !== today.month || promised.day !== today.day) return null;
      // Queued for a day the promise no longer has (edited since): obsolete.
      if (p.promisedAt.toISOString().slice(0, 10) !== job.date) return null;
      const file = p.fileId ? await prisma.receivableFile.findUnique({ where: { id: p.fileId }, select: { fileNo: true } }) : null;
      return {
        template: 'PROMISE_REMINDER',
        customer: p.customer,
        vars: { amountMinor: decimalToMinorUnits(p.amount), currency: p.currency, date: promised, fileNo: file?.fileNo ?? '-' },
      };
    }
  }
};

// Preferred channel first, then the other. Automated collection SMS is
// skipped while the İYS legal gate is off (§17, Q7) — e-mail is still used
// if the customer has an address.
type ChannelDecision = { channel: Channel; to: string } | { skip: 'SKIPPED_DISABLED' | 'SKIPPED_NO_ADDRESS' };

export const chooseChannel = (customer: Recipient, template: TemplateName, automatedDebtorSmsEnabled: boolean): ChannelDecision => {
  const order: Channel[] = customer.channelPreference === 'EMAIL' ? ['EMAIL', 'SMS'] : ['SMS', 'EMAIL'];
  let gated = false;
  for (const channel of order) {
    if (channel === 'SMS' && isAutomatedCollectionMessage(template) && !automatedDebtorSmsEnabled) {
      gated = true;
      continue;
    }
    const to = channel === 'SMS' ? customer.phone : customer.email;
    if (to) return { channel, to };
  }
  return { skip: gated ? 'SKIPPED_DISABLED' : 'SKIPPED_NO_ADDRESS' };
};

const TERMINAL: ReadonlyArray<string> = ['SENT', 'SKIPPED_NO_CONSENT', 'SKIPPED_DISABLED', 'SKIPPED_NO_ADDRESS'];
// A SENDING row older than this belongs to a worker that died mid-send; it
// may be taken over. (Accepted edge: if that worker's provider call did go
// through, the message is sent twice — at-least-once, never zero.)
const STALE_SENDING_MS = 10 * 60 * 1000;

const isUniqueViolation = (err: unknown): boolean =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';

const recordSkip = async (
  dedupeKey: string,
  template: TemplateName,
  customer: Recipient,
  status: 'SKIPPED_NO_CONSENT' | 'SKIPPED_DISABLED' | 'SKIPPED_NO_ADDRESS',
): Promise<boolean> => {
  try {
    await prisma.notificationDeliveryLog.create({
      data: { dedupeKey, template, customerId: customer.id, language: customer.preferredLanguage, status },
    });
    return true;
  } catch (err) {
    if (isUniqueViolation(err)) return false; // another run got there first
    throw err;
  }
};

// Atomically take ownership of the send. Returns false if another run owns
// it or already finished it.
const claim = async (dedupeKey: string, base: Prisma.NotificationDeliveryLogUncheckedCreateInput, now: Date): Promise<boolean> => {
  try {
    await prisma.notificationDeliveryLog.create({ data: { ...base, status: 'SENDING', attempts: 1 } });
    return true;
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
  }
  const retaken = await prisma.notificationDeliveryLog.updateMany({
    where: {
      dedupeKey,
      OR: [{ status: 'FAILED' }, { status: 'SENDING', updatedAt: { lt: new Date(now.getTime() - STALE_SENDING_MS) } }],
    },
    data: { status: 'SENDING', attempts: { increment: 1 }, channel: base.channel ?? null, recipientMasked: base.recipientMasked ?? null, error: null },
  });
  return retaken.count === 1;
};

export const processNotification = async (job: NotificationJob, deps: NotificationDeps): Promise<NotificationOutcome> => {
  const dedupeKey = dedupeKeyFor(job);
  const existing = await prisma.notificationDeliveryLog.findUnique({ where: { dedupeKey } });
  if (existing && TERMINAL.includes(existing.status)) return 'duplicate';

  const now = deps.now();
  const context = await loadContext(job, istanbulDate(now));
  if (!context) return 'obsolete';
  const { template, customer } = context;

  // KVKK: no consent, no message — and the decision is recorded.
  if (!customer.communicationConsent) {
    return (await recordSkip(dedupeKey, template, customer, 'SKIPPED_NO_CONSENT')) ? 'skipped-no-consent' : 'duplicate';
  }

  const decision = chooseChannel(customer, template, deps.automatedDebtorSmsEnabled);
  if ('skip' in decision) {
    const recorded = await recordSkip(dedupeKey, template, customer, decision.skip);
    if (!recorded) return 'duplicate';
    return decision.skip === 'SKIPPED_DISABLED' ? 'skipped-disabled' : 'skipped-no-address';
  }

  const rendered = renderTemplate(template, customer.preferredLanguage, { customerName: customer.fullName, ...context.vars });
  const sender = deps.senders[decision.channel];

  const owned = await claim(
    dedupeKey,
    {
      dedupeKey,
      template,
      customerId: customer.id,
      channel: decision.channel,
      language: customer.preferredLanguage,
      recipientMasked: maskRecipient(decision.channel, decision.to),
      provider: sender.provider,
      status: 'SENDING',
    },
    now,
  );
  if (!owned) return 'duplicate';

  try {
    const result = await sender.send({
      channel: decision.channel,
      to: decision.to,
      ...(decision.channel === 'EMAIL' ? { subject: rendered.subject } : {}),
      text: rendered.text,
    });
    await prisma.notificationDeliveryLog.update({
      where: { dedupeKey },
      data: { status: 'SENT', provider: result.provider, providerMessageId: result.providerMessageId, sentAt: deps.now(), error: null },
    });
    return 'sent';
  } catch (err) {
    await prisma.notificationDeliveryLog.update({
      where: { dedupeKey },
      data: { status: 'FAILED', error: (err instanceof Error ? err.message : String(err)).slice(0, 1000) },
    });
    throw err; // BullMQ retries with backoff; the log says why
  }
};

// ══════════ notification-dispatch (§12.2, hourly) ══════════
// Finds what should be said today and enqueues one job per message, with
// the dedupe key as jobId. Messages already recorded are not enqueued again;
// anything that slips through is still stopped by processNotification.
export const dispatchDueNotifications = async (
  today: LocalDate,
  enqueue: (job: NotificationJob, jobId: string) => Promise<void>,
): Promise<{ enqueued: number }> => {
  const activePlan = { status: 'ACTIVE' as const, file: { status: 'ACTIVE' as const } };
  const [due, overdue, promises] = await Promise.all([
    prisma.installment.findMany({ where: { status: 'DUE_TODAY', plan: activePlan }, select: { id: true } }),
    prisma.installment.findMany({ where: { status: { in: ['OVERDUE', 'PARTIAL_OVERDUE'] }, plan: activePlan }, select: { id: true } }),
    prisma.paymentPromise.findMany({ where: { status: 'PENDING', promisedAt: localDateToJsDate(today) }, select: { id: true, promisedAt: true } }),
  ]);
  const jobs: NotificationJob[] = [
    ...due.map((i) => ({ kind: 'due-reminder' as const, installmentId: i.id })),
    ...overdue.map((i) => ({ kind: 'overdue-notice' as const, installmentId: i.id })),
    ...promises.map((p) => ({ kind: 'promise-reminder' as const, promiseId: p.id, date: p.promisedAt.toISOString().slice(0, 10) })),
  ];
  if (jobs.length === 0) return { enqueued: 0 };

  const done = new Set(
    (
      await prisma.notificationDeliveryLog.findMany({
        // promise-<id>: the key before reminders were per day — a promise
        // already reminded under it today is not reminded twice.
        where: { dedupeKey: { in: [...jobs.map(dedupeKeyFor), ...promises.map((p) => `promise-${p.id}`)] }, status: { in: ['SENT', 'SKIPPED_NO_CONSENT', 'SKIPPED_DISABLED', 'SKIPPED_NO_ADDRESS'] } },
        select: { dedupeKey: true },
      })
    ).map((r) => r.dedupeKey),
  );
  let enqueued = 0;
  for (const job of jobs) {
    const key = dedupeKeyFor(job);
    if (done.has(key) || (job.kind === 'promise-reminder' && done.has(`promise-${job.promiseId}`))) continue;
    await enqueue(job, key);
    enqueued += 1;
  }
  return { enqueued };
};
