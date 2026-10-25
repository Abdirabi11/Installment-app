import type { CreateWebhookSubscriptionInput, WebhookEventInput } from '@alacak-takip/shared';
import type { Prisma } from '@prisma/client';
import type { Job } from 'bullmq';

import { prisma } from '../db.js';
import {
  webhookQueue,
  type WebhookDeliverJob,
  type WebhookEnvelope,
  type WebhookJob,
  type WebhookJobName,
} from '../jobs/queues.js';
import type { TraceContext } from '../middlewares/traceContext.js';
import { webhookDeliveryFailuresTotal } from '../observability/metrics.js';
import type { AuthContext } from '../security/authContext.js';
import { decrypt, encrypt } from '../security/encryption.js';
import { DomainError, NotFoundError } from '../security/errors.js';
import { writeAuditLog } from '../services/audit.service.js';
import {
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
  WEBHOOK_EVENT_HEADER,
  WEBHOOK_ID_HEADER,
  computeSignature,
  generateWebhookSecret,
} from './signature.js';
import { BlockedTargetError, assertTargetAllowed, postWebhook, type TargetPolicy } from './target.js';







type Meta = { ip: string | null; userAgent: string | null };

export type WebhookSubscriptionDto = {
  id: string;
  url: string;
  events: string[];
  isActive: boolean;
  createdAt: Date;
};


const dtoSelect = { id: true, url: true, events: true, isActive: true, createdAt: true } as const satisfies Prisma.WebhookSubscriptionSelect;



const redactUrl = (url: string): string => {
  const u = new URL(url);
  return `${u.origin}${u.pathname}${u.search ? '?…' : ''}`;
};



export const createWebhookSubscription = async (
  actor: AuthContext,
  input: CreateWebhookSubscriptionInput,
  policy: TargetPolicy,
  trace: TraceContext | undefined,
  meta: Meta,
): Promise<WebhookSubscriptionDto & { secret: string }> => {
  try {
    assertTargetAllowed(input.url, policy);
  } catch (err) {
    if (err instanceof BlockedTargetError) throw new DomainError('WEBHOOK_URL_NOT_ALLOWED', err.message);
    throw err;
  }
  const secret = generateWebhookSecret();

  const subscription = await prisma.$transaction(async (tx) => {
    const created = await tx.webhookSubscription.create({
      data: { url: input.url, events: input.events, secret: encrypt(secret) },
      select: dtoSelect,
    });
    await writeAuditLog(tx, trace, {
      userId: actor.userId,
      action: 'webhook.create',
      entityType: 'WebhookSubscription',
      entityId: created.id,
      newValue: { url: redactUrl(created.url), events: created.events },
      ip: meta.ip,
      userAgent: meta.userAgent,
      note: 'signing secret issued to administrator',
    });
    return created;
  });

  
  return { ...subscription, secret };
};

export const listWebhookSubscriptions = async (): Promise<{ items: WebhookSubscriptionDto[] }> => ({
  items: await prisma.webhookSubscription.findMany({ select: dtoSelect, orderBy: { createdAt: 'desc' } }),
});




export const disableWebhookSubscription = async (
  actor: AuthContext,
  id: string,
  reason: string,
  trace: TraceContext | undefined,
  meta: Meta,
): Promise<WebhookSubscriptionDto> =>
  prisma.$transaction(async (tx) => {
    const existing = await tx.webhookSubscription.findUnique({ where: { id }, select: dtoSelect });
    if (!existing) throw new NotFoundError('Webhook subscription not found');

    
    
    const { count } = await tx.webhookSubscription.updateMany({ where: { id, isActive: true }, data: { isActive: false } });
    if (count === 1) {
      await writeAuditLog(tx, trace, {
        userId: actor.userId,
        action: 'webhook.disable',
        entityType: 'WebhookSubscription',
        entityId: id,
        oldValue: { isActive: true },
        newValue: { isActive: false },
        ip: meta.ip,
        userAgent: meta.userAgent,
        note: reason,
      });
    }
    return { ...existing, isActive: false };
  });



export const buildEnvelope = (
  eventId: string,
  type: WebhookEventInput,
  data: WebhookEnvelope['data'],
  occurredAt: Date,
  requestId: string | null,
): WebhookEnvelope => ({ id: eventId, type, occurredAt: occurredAt.toISOString(), requestId, data });


export const enqueueWebhookEvent = async (envelope: WebhookEnvelope): Promise<void> => {
  await webhookQueue.add('dispatch', { envelope }, { jobId: `whd-${envelope.id}` });
};












export const WEBHOOK_RETRY_DELAY_MS = 5 * 60 * 1000;
export const DELIVER_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: 'exponential', delay: WEBHOOK_RETRY_DELAY_MS },
} as const;

export type WebhookDeps = TargetPolicy & { timeoutMs: number; now: () => Date };

export class WebhookDeliveryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WebhookDeliveryError';
  }
}

export type DispatchResult = { subscribers: number };
export type DeliverResult = { outcome: 'delivered'; statusCode: number; attempt: number } | { outcome: 'skipped'; reason: string };

const dispatch = async (envelope: WebhookEnvelope): Promise<DispatchResult> => {
  const subscriptions = await prisma.webhookSubscription.findMany({
    where: { isActive: true, events: { has: envelope.type } },
    select: { id: true },
  });
  for (const { id } of subscriptions) {
    
    
    const data: WebhookDeliverJob = { subscriptionId: id, envelope };
    await webhookQueue.add('deliver', data, { ...DELIVER_JOB_OPTIONS, jobId: `whs-${id}-${envelope.id}` });
  }
  return { subscribers: subscriptions.length };
};

const deliver = async (data: WebhookDeliverJob, attemptsMade: number, deps: WebhookDeps): Promise<DeliverResult> => {
  const { subscriptionId, envelope } = data;
  
  
  const subscription = await prisma.webhookSubscription.findUnique({ where: { id: subscriptionId } });
  if (!subscription) return { outcome: 'skipped', reason: 'subscription deleted' };
  if (!subscription.isActive) return { outcome: 'skipped', reason: 'subscription disabled' };
  if (!subscription.events.includes(envelope.type)) return { outcome: 'skipped', reason: 'event no longer subscribed' };

  const body = JSON.stringify(envelope);
  
  
  const timestamp = Math.floor(deps.now().getTime() / 1000);
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'user-agent': 'alacak-takip-webhooks/1.0',
    [WEBHOOK_ID_HEADER]: envelope.id,
    [WEBHOOK_EVENT_HEADER]: envelope.type,
    [TIMESTAMP_HEADER]: String(timestamp),
    [SIGNATURE_HEADER]: computeSignature(decrypt(subscription.secret), timestamp, body),
    ...(envelope.requestId ? { 'x-request-id': envelope.requestId } : {}),
  };

  const result = await postWebhook(subscription.url, headers, body, deps);
  const attempt = attemptsMade + 1;

  
  await prisma.webhookDelivery.create({
    data: {
      subscriptionId,
      eventId: envelope.id,
      eventType: envelope.type,
      payload: envelope as unknown as Prisma.InputJsonValue,
      attempt,
      statusCode: result.statusCode,
      error: result.ok ? null : result.error,
      deliveredAt: result.ok ? deps.now() : null,
    },
  });

  if (!result.ok) {
    webhookDeliveryFailuresTotal.inc();
    
    
    throw new WebhookDeliveryError(`webhook ${subscriptionId} attempt ${attempt} failed: ${result.error}`);
  }
  return { outcome: 'delivered', statusCode: result.statusCode, attempt };
};

export const createWebhookProcessor =
  (deps: WebhookDeps) =>
  async (job: Job<WebhookJob, unknown, WebhookJobName>): Promise<DispatchResult | DeliverResult> => {
    const data = job.data;
    if (job.name === 'dispatch' && !('subscriptionId' in data)) {
      return dispatch(data.envelope);
    }
    if (job.name === 'deliver' && 'subscriptionId' in data) {
      return deliver(data, job.attemptsMade, deps);
    }
    throw new Error(`webhook worker received a malformed job: ${job.name}`);
  };
