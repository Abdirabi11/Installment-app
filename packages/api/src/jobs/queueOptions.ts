import type { DefaultJobOptions } from 'bullmq';







export const DEFAULT_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 30_000 },
  
  
  removeOnComplete: { age: 7 * 24 * 3600, count: 10_000 },
  
  removeOnFail: false,
} as const satisfies DefaultJobOptions;
