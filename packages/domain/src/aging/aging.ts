import { addDays, type LocalDate } from '../schedule/localDate.js';






export type AgingBucketConfig = {
  readonly code: string;
  readonly minDays: number; 
  readonly maxDays: number | null; 
};


export const CURRENT_BUCKET = 'CURRENT';



export const UNCLASSIFIED_BUCKET = 'UNCLASSIFIED';



export const DEFAULT_AGING_BUCKETS: readonly AgingBucketConfig[] = [
  { code: 'EARLY', minDays: 1, maxDays: 7 },
  { code: 'FOLLOW_UP', minDays: 8, maxDays: 30 },
  { code: 'SERIOUS', minDays: 31, maxDays: 60 },
  { code: 'CRITICAL', minDays: 61, maxDays: 90 },
  { code: 'LEGAL_CANDIDATE', minDays: 91, maxDays: null },
];


export const bucketFor = (daysOverdue: number, buckets: readonly AgingBucketConfig[]): string => {
  if (daysOverdue <= 0) {
    return CURRENT_BUCKET;
  }
  const match = buckets.find((b) => daysOverdue >= b.minDays && (b.maxDays === null || daysOverdue <= b.maxDays));
  return match?.code ?? UNCLASSIFIED_BUCKET;
};

export const overdueDays = (dueDate: LocalDate, today: LocalDate): number => {
  const dueEpoch = Date.UTC(dueDate.year, dueDate.month - 1, dueDate.day);
  const todayEpoch = Date.UTC(today.year, today.month - 1, today.day);
  return Math.round((todayEpoch - dueEpoch) / 86_400_000);
};







export const bucketDueDateRange = (
  code: string,
  today: LocalDate,
  buckets: readonly AgingBucketConfig[] = DEFAULT_AGING_BUCKETS,
): { from?: LocalDate; to: LocalDate } | undefined => {
  const bucket = buckets.find((b) => b.code === code);
  if (!bucket) return undefined;
  const to = addDays(today, -bucket.minDays);
  return bucket.maxDays === null ? { to } : { from: addDays(today, -bucket.maxDays), to };
};
