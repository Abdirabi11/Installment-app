import { Queue } from 'bullmq';

import { bullConnection } from './connection.js';

// §11.2's fan-out queues, plus the queues §12.2's nightly schedule needs.
// Named exactly as the architecture's own code sample: riskQueue,
// notificationQueue, promiseQueue, taskQueue, webhookQueue.

export type RiskRecomputeJob = { customerId: string };
export const riskQueue = new Queue<RiskRecomputeJob>('risk', { connection: bullConnection });

export type CollectionReceiptJob = { collectionId: string };
export const notificationQueue = new Queue<CollectionReceiptJob>('notification', { connection: bullConnection });

export type PromiseReevaluateJob = { customerId: string };
export const promiseQueue = new Queue<PromiseReevaluateJob>('promise', { connection: bullConnection });

export type TaskCloseResolvedJob = { fileId: string };
export const taskQueue = new Queue<TaskCloseResolvedJob>('task', { connection: bullConnection });

export type WebhookDispatchJob = { event: string; payload: Record<string, unknown> };
export const webhookQueue = new Queue<WebhookDispatchJob>('webhook', { connection: bullConnection });

// §12.2's nightly sweep — one queue, three repeatable jobs (registered in
// worker.ts), so all scheduled work shares one BullMQ scheduler rather than
// node-cron racing across API instances — §12.1.
export type SweepJob = Record<string, never>;
export const sweepQueue = new Queue<SweepJob>('sweep', { connection: bullConnection });

// §16 — "anything heavier is enqueued: the endpoint returns 202 with a job
// id, the worker generates with ExcelJS or PDFKit, uploads to S3". Filters
// are plain strings (not Date/bigint) because BullMQ serialises job data as
// JSON.
export type ExportJobData = {
  reportType: 'FINANCIAL_SUMMARY' | 'COLLECTION_REPORT' | 'AGING_REPORT' | 'CASH_FLOW' | 'STAFF_PERFORMANCE';
  format: 'EXCEL' | 'PDF';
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
export const exportQueue = new Queue<ExportJobData, ExportJobResult>('export', { connection: bullConnection });
