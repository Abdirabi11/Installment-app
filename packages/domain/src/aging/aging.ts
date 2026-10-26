import { addDays, type LocalDate } from '../schedule/localDate.js';

// §25.1 flags that the client spec itself gives two independent aging
// configurations (dashboard vs. report) with different ranges. Rather than
// hardcode either, bucketFor() takes the bucket config as data — the
// service layer decides which configuration applies (and could source it
// from SystemSetting, the same way risk weights are tunable — §15).
export type AgingBucketConfig = {
  readonly code: string;
  readonly minDays: number; // inclusive
  readonly maxDays: number | null; // inclusive; null = unbounded ("90+")
};

// Not yet overdue.
export const CURRENT_BUCKET = 'CURRENT';
// Overdue, but no configured bucket covers this many days — a
// configuration gap, not "not overdue". Kept distinct from CURRENT so a
// caller never mistakes "unclassified" for "current".
export const UNCLASSIFIED_BUCKET = 'UNCLASSIFIED';

// A reasonable default matching §25.1's simpler configuration
// (1–7 / 8–30 / 31–60 / 61–90 / 90+). Callers may supply any other config.
export const DEFAULT_AGING_BUCKETS: readonly AgingBucketConfig[] = [
  { code: 'EARLY', minDays: 1, maxDays: 7 },
  { code: 'FOLLOW_UP', minDays: 8, maxDays: 30 },
  { code: 'SERIOUS', minDays: 31, maxDays: 60 },
  { code: 'CRITICAL', minDays: 61, maxDays: 90 },
  { code: 'LEGAL_CANDIDATE', minDays: 91, maxDays: null },
];

// Pure. §9's aging module — bucketFor(), overdueDays().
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

// The due dates whose installments fall in an aging bucket on `today`:
// overdueDays(due, today) ∈ [minDays, maxDays] ⇔ due ∈ [today − maxDays,
// today − minDays]. `from` is absent for an open-ended bucket (90+). Used to
// list the files behind a dashboard aging segment; together with an overdue
// installment status it selects exactly the installments bucketFor() would
// put in that bucket. undefined for an unknown code.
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
