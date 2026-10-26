import type { Job, Queue, Worker } from 'bullmq';

import { logWithContext } from '../observability/logger.js';
import { jobFailuresTotal, jobsDeadLetteredTotal } from '../observability/metrics.js';
import type { DeadLetterJob } from './queues.js';

// Called for every failed attempt of every job (worker 'failed' event).
// Counts it; and once the job has used all its attempts, copies it to the
// dead-letter queue (§12.2) and raises the alert line. The DLQ jobId is
// derived from the original, so a duplicate 'failed' event can't file the
// same job twice.
export const handleJobFailure = async <D, R, N extends string>(
  queueName: string,
  job: Job<D, R, N> | undefined,
  err: Error,
  deadLetter: Queue<DeadLetterJob>,
): Promise<'retrying' | 'dead-lettered'> => {
  jobFailuresTotal.inc({ queue: queueName });
  const attempts = job?.opts.attempts ?? 1;
  const attemptsMade = job?.attemptsMade ?? attempts;

  if (job && attemptsMade < attempts) {
    logWithContext('warn', 'job attempt failed; will retry', {
      queue: queueName,
      jobName: job.name,
      jobId: job.id,
      attemptsMade,
      attempts,
      error: err.message,
    });
    return 'retrying';
  }

  await deadLetter.add(
    `${queueName}.${job?.name ?? 'unknown'}`,
    {
      queue: queueName,
      name: job?.name ?? 'unknown',
      jobId: job?.id ?? null,
      data: job?.data ?? null,
      failedReason: err.message,
      attemptsMade,
      failedAt: new Date().toISOString(),
    },
    job?.id ? { jobId: `dlq-${queueName}-${job.id}` } : {},
  );
  jobsDeadLetteredTotal.inc({ queue: queueName });
  logWithContext('fatal', `JOB DEAD-LETTERED [${queueName}]`, {
    alert: 'JOB_DEAD_LETTERED',
    queue: queueName,
    jobName: job?.name,
    jobId: job?.id,
    attemptsMade,
    error: err.message,
  });
  return 'dead-lettered';
};

// Wires handleJobFailure onto a worker. A failure inside the handler itself
// (e.g. Redis down while dead-lettering) is logged, never thrown into
// BullMQ's event emitter.
export const attachFailureHandling = <D, R, N extends string>(worker: Worker<D, R, N>, deadLetter: Queue<DeadLetterJob>): void => {
  worker.on('failed', (job, err) => {
    handleJobFailure(worker.name, job, err, deadLetter).catch((handlerErr: unknown) => {
      logWithContext('error', 'failed to record job failure', {
        queue: worker.name,
        jobId: job?.id,
        error: handlerErr instanceof Error ? handlerErr.message : handlerErr,
      });
    });
  });
};
