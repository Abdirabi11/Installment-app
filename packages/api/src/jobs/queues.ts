import type { ReportTypeInput } from '@alacak-takip/shared';
import { Queue } from 'bullmq';

import { bullConnection } from './connection.js';
import { DEFAULT_JOB_OPTIONS } from './queueOptions.js';

// §11.2's fan-out queues, plus the queues §12.2's nightly schedule needs.
// Named exactly as the architecture's own code sample: riskQueue,
// notificationQueue, promiseQueue, taskQueue, webhookQueue.
//
// Every queue gets DEFAULT_JOB_OPTIONS (3 attempts, exponential backoff,
// failed jobs kept) — §12.2. `opts` keeps that in one place.
const opts = { connection: bullConnection, defaultJobOptions: DEFAULT_JOB_OPTIONS };

export type RiskRecomputeJob = { customerId: string };
export const riskQueue = new Queue<RiskRecomputeJob>('risk', opts);

// §17 — one job per logical message. The job name is its `kind`; the jobId
// is its dedupe key (see services/notification.service.ts), so BullMQ itself
// drops a re-add while the job is still known.
export type NotificationJob =
  | { kind: 'collection-receipt'; collectionId: string }
  | { kind: 'due-reminder'; installmentId: string }
  | { kind: 'overdue-notice'; installmentId: string }
  // date: the promised day (YYYY-MM-DD) the reminder is for — §39 "Ödeme
  // sözü bugün" follows the promise when an edit moves it (client 2026-11-01).
  | { kind: 'promise-reminder'; promiseId: string; date: string };
export const notificationQueue = new Queue<NotificationJob>('notification', opts);

export type PromiseReevaluateJob = { customerId: string };
export const promiseQueue = new Queue<PromiseReevaluateJob>('promise', opts);

export type TaskCloseResolvedJob = { fileId: string };
export const taskQueue = new Queue<TaskCloseResolvedJob>('task', opts);

// §19 — two job names on one queue (see webhooks/webhook.service.ts):
//   dispatch  one per event: finds the active subscriptions for it and adds
//             one `deliver` job each (jobId whd-<eventId>, so a replayed
//             event is not dispatched twice);
//   deliver   one per (subscription, event): the signed POST, one
//             WebhookDelivery row per attempt. Its own retries, so a dead
//             subscriber never delays or re-sends to a healthy one.
// JSON-only data: BullMQ serialises it.
export type WebhookEnvelope = {
  id: string; // eventId — stable across retries, sent as X-Webhook-Id
  type: string;
  occurredAt: string;
  requestId: string | null; // §20: one id from the browser to the subscriber
  data: Record<string, string | number | boolean | null>;
};
export type WebhookDispatchJob = { envelope: WebhookEnvelope };
export type WebhookDeliverJob = { subscriptionId: string; envelope: WebhookEnvelope };
export type WebhookJob = WebhookDispatchJob | WebhookDeliverJob;
export type WebhookJobName = 'dispatch' | 'deliver';
export const webhookQueue = new Queue<WebhookJob, unknown, WebhookJobName>('webhook', opts);

// §12.2's nightly sweep — one queue, three repeatable jobs (registered in
// worker.ts), so all scheduled work shares one BullMQ scheduler rather than
// node-cron racing across API instances — §12.1.
export type SweepJob = Record<string, never>;
export const sweepQueue = new Queue<SweepJob>('sweep', opts);

// §16 — "anything heavier is enqueued: the endpoint returns 202 with a job
// id, the worker generates with ExcelJS or PDFKit, uploads to S3". Filters
// are plain strings (not Date/bigint) because BullMQ serialises job data as
// JSON.
export type ExportJobData = {
  reportType: ReportTypeInput;
  format: 'CSV' | 'EXCEL' | 'PDF';
  requestedById: string;
  filters: {
    dateFrom?: string;
    dateTo?: string;
    branchId?: string;
    staffId?: string;
    groupBy?: 'DAY' | 'WEEK' | 'MONTH';
    bucket?: string;
    method?: string;
    // §4 ALACAK TÜRÜ, as on screen.
    receivableType?: 'TEDAVI' | 'ORTODONTI';
  };
};
// fileName: what the browser saves it as ("Yaşlandırma Raporu 2026-09-30.pdf").
export type ExportJobResult = { downloadUrl: string; storageKey: string; fileName: string };
// §12.2's `report-export` queue (on demand).
export const exportQueue = new Queue<ExportJobData, ExportJobResult>('report-export', opts);

// §12.4 Adli Muhasebe — one job per ReconciliationFinding without a report,
// enqueued after nightly-reconciliation with jobId forensic-<findingId>.
export type ForensicJobData = { findingId: string };
export const forensicQueue = new Queue<ForensicJobData>('forensic', opts);


// §12.2 dead-letter queue: a copy of every job that exhausted its attempts,
// with the reason. Nothing consumes it automatically — it is the operator's
// worklist, alerted on via jobs_dead_lettered_total.
export type DeadLetterJob = {
  queue: string;
  name: string;
  jobId: string | null;
  data: unknown;
  failedReason: string;
  attemptsMade: number;
  failedAt: string;
};
export const deadLetterQueue = new Queue<DeadLetterJob>('dead-letter', {
  connection: bullConnection,
  defaultJobOptions: { removeOnComplete: false, removeOnFail: false },
});
