import { Queue } from 'bullmq';

import { bullConnection } from './connection.js';
import { DEFAULT_JOB_OPTIONS } from './queueOptions.js';







const opts = { connection: bullConnection, defaultJobOptions: DEFAULT_JOB_OPTIONS };

export type RiskRecomputeJob = { customerId: string };
export const riskQueue = new Queue<RiskRecomputeJob>('risk', opts);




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









export type WebhookEnvelope = {
  id: string; 
  type: string;
  occurredAt: string;
  requestId: string | null; 
  data: Record<string, string | number | boolean | null>;
};
export type WebhookDispatchJob = { envelope: WebhookEnvelope };
export type WebhookDeliverJob = { subscriptionId: string; envelope: WebhookEnvelope };
export type WebhookJob = WebhookDispatchJob | WebhookDeliverJob;
export type WebhookJobName = 'dispatch' | 'deliver';
export const webhookQueue = new Queue<WebhookJob, unknown, WebhookJobName>('webhook', opts);




export type SweepJob = Record<string, never>;
export const sweepQueue = new Queue<SweepJob>('sweep', opts);





export type ExportJobData = {
  reportType: 'FINANCIAL_SUMMARY' | 'COLLECTION_REPORT' | 'AGING_REPORT' | 'CASH_FLOW' | 'STAFF_PERFORMANCE' | 'MONTHLY_SUMMARY';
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
  };
};

export type ExportJobResult = { downloadUrl: string; storageKey: string; fileName: string };

export const exportQueue = new Queue<ExportJobData, ExportJobResult>('report-export', opts);



export type ForensicJobData = { findingId: string };
export const forensicQueue = new Queue<ForensicJobData>('forensic', opts);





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
