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
import {
  notifyLegalThreshold,
  runAccountingDailyDigests,
  runDailyDueReminder,
  runLegalThresholdDigest,
  runOverdueDigest,
  runPromiseDueToday,
  runTaskOverdueDigest,
} from './services/staffNotification.service.js';
import { readAgingClasses } from './services/settings.service.js';
import { createWebhookProcessor } from './webhooks/webhook.service.js';

// Separate entrypoint: BullMQ processors register here, never in server.ts —
// a slow PDF export must not block a collection posting. Sprint 6.
//
// riskQueue and taskQueue are documented stubs: the real risk-scoring engine
// and task closing belong to later sprints. Their Workers exist now so the
// fan-out in events/fanout.ts has somewhere to land jobs without them piling
// up unconsumed, but processing there is log-only.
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

// §17 — real delivery. Senders are built once per process (each with its
// own circuit breaker); the legal gate comes from env.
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

// §19 — outbound webhooks: `dispatch` fans an event out to its subscribers,
// `deliver` makes the signed POST and records the attempt (see
// webhooks/webhook.service.ts for the retry schedule). Concurrency 5: one
// subscriber timing out must not stall everyone else's deliveries.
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

// A fresh payment can settle a customer's pending promise immediately rather
// than waiting for the 00:20 nightly sweep — the same evaluatePromises(),
// scoped to this one customer. A promise due today is settled only as KEPT
// (§23: the customer has the whole promised day).
const promiseWorker = new Worker<PromiseReevaluateJob>(
  'promise',
  async (job: Job<PromiseReevaluateJob>) => {
    const now = new Date();
    const result = await evaluatePromises(istanbulDate(now), now, { trigger: 'COLLECTION', customerId: job.data.customerId });
    logWithContext('info', 'promise reevaluate (per-customer)', { jobId: job.id, ...result });
  },
  { connection: bullConnection },
);

// close-resolved (closing open CollectionTasks once the installments they
// were raised for are paid off) is out of Sprint 6's scope — none of its 5
// steps ask for it — so this stays a documented stub.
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

// §12.2's nightly schedule — repeatable jobs on one queue/worker rather than
// node-cron, so the schedule is shared across API instances instead of each
// one racing to fire its own timer — §12.1.
const sweepWorker = new Worker<SweepJob>(
  'sweep',
  async (job: Job<SweepJob>) => {
    const now = new Date();
    // The İstanbul calendar day (§4.2) — never the UTC one, which is still
    // yesterday until 03:00 İstanbul time.
    const today = istanbulDate(now);

    switch (job.name) {
      case 'daily-status-sweep': {
        const result = await dailyStatusSweep(today, now);
        logWithContext('info', 'daily status sweep complete', { jobId: job.id, ...result });
        return;
      }
      case 'aging-task-generator': {
        // §20 gecikme sınıfları from Sistem Ayarları drive the §21 tasks and
        // the §39 "Hukuki takip eşiği aşıldı" notice (the last class).
        const classes = await readAgingClasses();
        const result = await agingTaskGenerator(today, now, classes);
        const thresholdDays = classes.at(-1)?.minDays ?? 91;
        const legalNotices = await notifyLegalThreshold(today, thresholdDays);
        // Muhasebe: one digest per night of the files that crossed it.
        const legalDigests = await runLegalThresholdDigest(today, thresholdDays);
        logWithContext('info', 'aging task generator complete', { jobId: job.id, ...result, legalNotices, legalDigests });
        return;
      }
      case 'promise-evaluator': {
        // Promises whose Söz Tarihi ended yesterday or earlier (§23).
        const result = await evaluatePromises(today, now, { trigger: 'SWEEP' });
        logWithContext('info', 'promise evaluator (nightly) complete', { jobId: job.id, ...result });
        return;
      }
      case 'nightly-reconciliation': {
        // §12.3 — the ultimate safety net. Logged inside the function at
        // 'fatal' when mismatches are found; this line just records that the
        // job itself ran to completion.
        const result = await runNightlyReconciliation(now);
        logWithContext('info', 'nightly reconciliation job finished', { jobId: job.id, totalMismatches: result.totalMismatches });
        // §12.4 — a forensic report for every finding still without one
        // (tonight's and any the hook missed before). jobId per finding, so
        // a finding is queued once however often this runs. A failure here
        // must not fail this job: its retry would run every check again and
        // record each finding twice. The next night picks up what was missed.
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
        // §12.2 hourly — due today, overdue, promise today. jobId = dedupe key.
        const result = await dispatchDueNotifications(today, async (data, jobId) => {
          await notificationQueue.add(data.kind, data, { jobId });
        });
        logWithContext('info', 'notification dispatch complete', { jobId: job.id, ...result });
        return;
      }
      case 'daily-due-reminder': {
        // 08:30 İstanbul — each agent's and branch manager's in-app digest of
        // what falls due today (effective due date, §8.1), pushed over
        // Socket.IO. One row per (day, user): a retry notifies nobody twice.
        const result = await runDailyDueReminder(today);
        // §39: Vade geçti, Ödeme sözü bugün, Görev gecikti — the same 08:30 pass.
        const overdue = await runOverdueDigest(today);
        const promisesToday = await runPromiseDueToday(today);
        const tasksLate = await runTaskOverdueDigest(today);
        // §34 Muhasebe "Tahsilat kontrolü" (client 2026-11-02): one
        // all-branches digest each for Bugün vadesi gelen and Vadesi geçti.
        const accountingDigests = await runAccountingDailyDigests(today);
        logWithContext('info', 'daily due reminder complete', { jobId: job.id, ...result, overdue, promisesToday, tasksLate, accountingDigests });
        return;
      }
      case 'idempotency-gc': {
        // §12.2 03:00 — expired Idempotency-Key records (24 h TTL) would
        // otherwise accumulate forever.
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

// §16 — the export worker. Generates with ExcelJS/PDFKit, uploads to S3,
// signs a download URL, and returns it as the job's result so
// export.service.ts's getExportStatus() (an HTTP polling endpoint) can read
// job.returnvalue directly — no separate ExportJob DB table needed, BullMQ
// already tracks job state and result.
//
// export:ready goes out via realtime/emitter.ts's Redis-backed Emitter, not
// a live Socket.IO Server — this Worker runs in a separate OS process from
// the one holding the actual browser connection (server.ts), and the
// Emitter is exactly the mechanism that lets a process with no sockets of
// its own still deliver into a room another process is serving.
const exportWorker = new Worker<ExportJobData, ExportJobResult>(
  'report-export',
  async (job: Job<ExportJobData, ExportJobResult>): Promise<ExportJobResult> => {
    const result = await processExportJob(job);
    logWithContext('info', 'export job complete', { jobId: job.id, reportType: job.data.reportType, format: job.data.format });
    return result;
  },
  { connection: bullConnection },
);

// §12.4 Adli Muhasebe. The AI step only with AI_FORENSICS_ENABLED (KVKK,
// Q9); the deterministic rules always run. Concurrency 1: findings are few
// and each AI run is a paid, multi-step model conversation.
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
      // attemptsMade counts the attempts already failed before this one.
      isFinalAttempt: job.attemptsMade + 1 >= (job.opts.attempts ?? 1),
    });
    logWithContext('info', 'forensic job complete', { jobId: job.id, findingId: job.data.findingId, ...result });
    return result;
  },
  { connection: bullConnection, concurrency: 1 },
);

const workers = [riskWorker, notificationWorker, webhookWorker, promiseWorker, taskWorker, sweepWorker, exportWorker, forensicWorker];

// §12.2 retry policy: every failed attempt is counted (job_failures_total);
// a job that has used all its attempts is copied to the dead-letter queue
// and alerted (jobs_dead_lettered_total, fatal log). See jobs/failures.ts.
// (One call per worker rather than a loop over `workers`: each Worker has
// its own job-data type, which a single generic call can't take as a union.)
attachFailureHandling(riskWorker, deadLetterQueue);
attachFailureHandling(notificationWorker, deadLetterQueue);
attachFailureHandling(webhookWorker, deadLetterQueue);
attachFailureHandling(promiseWorker, deadLetterQueue);
attachFailureHandling(taskWorker, deadLetterQueue);
attachFailureHandling(sweepWorker, deadLetterQueue);
attachFailureHandling(exportWorker, deadLetterQueue);
attachFailureHandling(forensicWorker, deadLetterQueue);

// Registers the §12.2 schedule entries in jobs/schedule.ts (the rest —
// legal-candidate-flagger, risk-recompute-all, etc. — belong to later
// sprints) as İstanbul-time job schedulers, removing any stale ones
// (syncSweepSchedule). Idempotent across worker restarts and replicas.
const registerSweepSchedule = async (): Promise<void> => {
  const { removed } = await syncSweepSchedule(sweepQueue);
  if (removed.length > 0) {
    logWithContext('info', 'removed stale sweep schedulers', { removed });
  }
};

// §20 — internal Prometheus endpoint (reconciliation_mismatches_total and
// friends live in this process, where the jobs run).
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

// §22 hardening — graceful shutdown. Worker.close() (no `force` argument)
// stops pulling new jobs from Redis and waits for whatever job is currently
// active on that worker to finish before resolving — an in-progress export
// or reconciliation run is allowed to complete rather than being cut off
// mid-write. Only once every worker has drained do the shared connections
// (BullMQ's Redis client, Prisma, the realtime emitter's Redis client) get
// released.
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
