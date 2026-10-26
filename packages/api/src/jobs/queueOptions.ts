import type { DefaultJobOptions } from 'bullmq';

// §12.2 "All jobs idempotent and safe to rerun. Retry policy: 3 attempts,
// exponential backoff, dead-letter queue with alerting." Applied to every
// queue in queues.ts. Backoff: 30 s, 60 s between the three attempts — long
// enough to ride out a provider blip, short enough that a receipt still
// arrives the same minute-ish. A job that exhausts them is copied to the
// dead-letter queue (jobs/failures.ts).
export const DEFAULT_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 30_000 },
  // Completed jobs are only needed briefly (and a completed notification job
  // is also what makes BullMQ ignore a re-add with the same jobId).
  removeOnComplete: { age: 7 * 24 * 3600, count: 10_000 },
  // Failed jobs stay until someone has looked: they are the evidence.
  removeOnFail: false,
} as const satisfies DefaultJobOptions;
