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
  | { kind: 'promise-reminder'; promiseId: string };
export const notificationQueue = new Queue<NotificationJob>('notification', opts);

export type PromiseReevaluateJob = { customerId: string };
export const promiseQueue = new Queue<PromiseReevaluateJob>('promise', opts);

export type TaskCloseResolvedJob = { fileId: string };
export const taskQueue = new Queue<TaskCloseResolvedJob>('task', opts);

export type WebhookDispatchJob = { event: string; payload: Record<string, unknown> };
export const webhookQueue = new Queue<WebhookDispatchJob>('webhook', opts);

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
  reportType: 'FINANCIAL_SUMMARY' | 'COLLECTION_REPORT' | 'AGING_REPORT' | 'CASH_FLOW' | 'STAFF_PERFORMANCE';
  format: 'CSV' | 'EXCEL' | 'PDF';
  requestedById: string;
  filters: {
    dateFrom?: string;
    dateTo?: string;
    branchId?: string;
    staffId?: string;
    groupBy?: 'DAY' | 'WEEK' | 'MONTH';
    bucket?: string;
  };
};
export type ExportJobResult = { downloadUrl: string; storageKey: string };
// §12.2's `report-export` queue (on demand).
export const exportQueue = new Queue<ExportJobData, ExportJobResult>('report-export', opts);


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
