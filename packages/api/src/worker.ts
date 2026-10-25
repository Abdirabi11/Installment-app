import { Worker, type Job } from 'bullmq';

import { env } from './config/env.js';
import { prisma } from './db.js';
import { createAnthropicForensicClient, type ForensicAgentConfig } from './ai/forensicAgent.js';
import { processExportJob } from './exports/export.service.js';
import { bullConnection } from './jobs/connection.js';
import { syncSweepSchedule } from './jobs/schedule.js';
import { closeEmitter } from './realtime/emitter.js';
import {
  deadLetterQueue,
  forensicQueue,
  notificationQueue,
  sweepQueue,
  type ForensicJobData,
  type NotificationJob,
  type ExportJobData,
  type ExportJobResult,
  type PromiseReevaluateJob,
  type RiskRecomputeJob,
  type SweepJob,
  type TaskCloseResolvedJob,
  type WebhookJob,
  type WebhookJobName,
} from './jobs/queues.js';
import { createSenders } from './comms/senders.js';
import { attachFailureHandling } from './jobs/failures.js';
import { logWithContext } from './observability/logger.js';
import { startMetricsServer } from './observability/metrics.js';
import { agingTaskGenerator, dailyStatusSweep } from './services/aging.service.js';
import { purgeExpiredIdempotencyRecords } from './services/idempotency.service.js';
import { dispatchDueNotifications, processNotification, type NotificationDeps } from './services/notification.service.js';
import { istanbulDate } from './services/localDate.util.js';
import { evaluatePromises } from './services/promise.service.js';
import { enqueueForensicForOpenFindings, runForensicForFinding } from './services/forensic.service.js';
import { runNightlyReconciliation } from './services/reconciliation.service.js';
import { runDailyDueReminder } from './services/staffNotification.service.js';
import { createWebhookProcessor } from './webhooks/webhook.service.js';








const riskWorker = new Worker<RiskRecomputeJob>(
  'risk',
  async (job: Job<RiskRecomputeJob>) => {
    logWithContext('info', 'risk recompute stub — real engine lands in a later sprint', {
      jobId: job.id,
      customerId: job.data.customerId,
    });
  },
  { connection: bullConnection },
);



const notificationDeps: NotificationDeps = {
  senders: createSenders(env),
  automatedDebtorSmsEnabled: env.AUTOMATED_DEBTOR_SMS_ENABLED,
  now: () => new Date(),
};

const notificationWorker = new Worker<NotificationJob>(
  'notification',
  async (job: Job<NotificationJob>) => {
    const outcome = await processNotification(job.data, notificationDeps);
    logWithContext('info', 'notification processed', { jobId: job.id, kind: job.data.kind, outcome });
    return outcome;
  },
  { connection: bullConnection },
);





const processWebhook = createWebhookProcessor({
  allowLocalTargets: env.WEBHOOK_ALLOW_LOCAL_TARGETS,
  timeoutMs: env.WEBHOOK_TIMEOUT_MS,
  now: () => new Date(),
});
const webhookWorker = new Worker<WebhookJob, unknown, WebhookJobName>(
  'webhook',
  async (job: Job<WebhookJob, unknown, WebhookJobName>) => {
    const result = await processWebhook(job);
    logWithContext('info', `webhook ${job.name} complete`, { jobId: job.id, result });
    return result;
  },
  { connection: bullConnection, concurrency: 5 },
);




const promiseWorker = new Worker<PromiseReevaluateJob>(
  'promise',
  async (job: Job<PromiseReevaluateJob>) => {
    const now = new Date();
    const result = await evaluatePromises(istanbulDate(now), now, job.data.customerId);
    logWithContext('info', 'promise reevaluate (per-customer)', { jobId: job.id, ...result });
  },
  { connection: bullConnection },
);




const taskWorker = new Worker<TaskCloseResolvedJob>(
  'task',
  async (job: Job<TaskCloseResolvedJob>) => {
    logWithContext('info', 'task close-resolved stub — real logic lands in a later sprint', {
      jobId: job.id,
      fileId: job.data.fileId,
    });
  },
  { connection: bullConnection },
);




const sweepWorker = new Worker<SweepJob>(
  'sweep',
  async (job: Job<SweepJob>) => {
    const now = new Date();
    
    
    const today = istanbulDate(now);

    switch (job.name) {
      case 'daily-status-sweep': {
        const result = await dailyStatusSweep(today, now);
        logWithContext('info', 'daily status sweep complete', { jobId: job.id, ...result });
        return;
      }
      case 'aging-task-generator': {
        const result = await agingTaskGenerator(today, now);
        logWithContext('info', 'aging task generator complete', { jobId: job.id, ...result });
        return;
      }
      case 'promise-evaluator': {
        const result = await evaluatePromises(today, now);
        logWithContext('info', 'promise evaluator (nightly) complete', { jobId: job.id, ...result });
        return;
      }
      case 'nightly-reconciliation': {
        
        
        
        const result = await runNightlyReconciliation(now);
        logWithContext('info', 'nightly reconciliation job finished', { jobId: job.id, totalMismatches: result.totalMismatches });
        
        
        
        
        
        try {
          const queued = await enqueueForensicForOpenFindings(async (findingId) => {
            await forensicQueue.add('investigate', { findingId }, { jobId: `forensic-${findingId}` });
          });
          logWithContext('info', 'forensic jobs enqueued', { jobId: job.id, queued });
        } catch (err: unknown) {
          logWithContext('error', 'forensic enqueue failed — retried with the next nightly run', {
            jobId: job.id,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        return;
      }
      case 'notification-dispatch': {
        
        const result = await dispatchDueNotifications(today, async (data, jobId) => {
          await notificationQueue.add(data.kind, data, { jobId });
        });
        logWithContext('info', 'notification dispatch complete', { jobId: job.id, ...result });
        return;
      }
      case 'daily-due-reminder': {
        
        
        
        const result = await runDailyDueReminder(today);
        logWithContext('info', 'daily due reminder complete', { jobId: job.id, ...result });
        return;
      }
      case 'idempotency-gc': {
        
        
        const purged = await purgeExpiredIdempotencyRecords(now);
        logWithContext('info', 'idempotency gc complete', { jobId: job.id, purged });
        return;
      }
      default:
        logWithContext('error', `sweep worker received unknown job name: ${job.name}`, { jobId: job.id });
    }
  },
  { connection: bullConnection },
);












const exportWorker = new Worker<ExportJobData, ExportJobResult>(
  'report-export',
  async (job: Job<ExportJobData, ExportJobResult>): Promise<ExportJobResult> => {
    const result = await processExportJob(job);
    logWithContext('info', 'export job complete', { jobId: job.id, reportType: job.data.reportType, format: job.data.format });
    return result;
  },
  { connection: bullConnection },
);




const forensicAi: ForensicAgentConfig | null =
  env.AI_FORENSICS_ENABLED && env.ANTHROPIC_API_KEY
    ? {
        client: createAnthropicForensicClient({ apiKey: env.ANTHROPIC_API_KEY, timeoutMs: env.AI_FORENSICS_TIMEOUT_MS }),
        model: env.AI_FORENSICS_MODEL,
        maxSteps: env.AI_FORENSICS_MAX_STEPS,
        maxTokens: env.AI_FORENSICS_MAX_TOKENS,
      }
    : null;
const forensicWorker = new Worker<ForensicJobData>(
  'forensic',
  async (job: Job<ForensicJobData>) => {
    const result = await runForensicForFinding(job.data.findingId, {
      ai: forensicAi,
      repostWindowMinutes: env.FORENSIC_REPOST_WINDOW_MINUTES,
      
      isFinalAttempt: job.attemptsMade + 1 >= (job.opts.attempts ?? 1),
    });
    logWithContext('info', 'forensic job complete', { jobId: job.id, findingId: job.data.findingId, ...result });
    return result;
  },
  { connection: bullConnection, concurrency: 1 },
);

const workers = [riskWorker, notificationWorker, webhookWorker, promiseWorker, taskWorker, sweepWorker, exportWorker, forensicWorker];






attachFailureHandling(riskWorker, deadLetterQueue);
attachFailureHandling(notificationWorker, deadLetterQueue);
attachFailureHandling(webhookWorker, deadLetterQueue);
attachFailureHandling(promiseWorker, deadLetterQueue);
attachFailureHandling(taskWorker, deadLetterQueue);
attachFailureHandling(sweepWorker, deadLetterQueue);
attachFailureHandling(exportWorker, deadLetterQueue);
attachFailureHandling(forensicWorker, deadLetterQueue);





const registerSweepSchedule = async (): Promise<void> => {
  const { removed } = await syncSweepSchedule(sweepQueue);
  if (removed.length > 0) {
    logWithContext('info', 'removed stale sweep schedulers', { removed });
  }
};



const metricsServer = startMetricsServer(env.METRICS_PORT);

registerSweepSchedule()
  .then(() => {
    logWithContext('info', 'worker entrypoint started — sweep schedule registered', {
      queues: ['risk', 'notification', 'promise', 'task', 'webhook', 'sweep', 'report-export', 'forensic'],
    });
  })
  .catch((err: unknown) => {
    logWithContext('error', 'failed to register sweep schedule', {
      error: err instanceof Error ? err.message : err,
    });
  });








let shuttingDown = false;

const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  logWithContext('info', 'worker shutdown signal received — draining active jobs', { signal });

  const forceExitTimer = setTimeout(() => {
    logWithContext('fatal', 'worker graceful shutdown timed out after 30s — forcing exit');
    process.exit(1);
  }, 30_000);
  forceExitTimer.unref();

  try {
    await Promise.all(workers.map((worker) => worker.close()));
    await new Promise<void>((resolve) => metricsServer.close(() => resolve()));
    await prisma.$disconnect();
    await Promise.all([bullConnection.quit(), closeEmitter()]);
    logWithContext('info', 'worker shutdown complete');
    clearTimeout(forceExitTimer);
    process.exit(0);
  } catch (err) {
    logWithContext('error', 'error during worker graceful shutdown', {
      error: err instanceof Error ? err.message : err,
    });
    clearTimeout(forceExitTimer);
    process.exit(1);
  }
};

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
