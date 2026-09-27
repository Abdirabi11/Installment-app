// §12.2 nightly schedule, as data: worker.ts registers exactly these as
// BullMQ repeatable jobs on the sweep queue, and its switch handles exactly
// these names. Kept separate from worker.ts (which starts Workers on import)
// so the schedule itself can be asserted in a test.
export const SWEEP_SCHEDULE = [
  { name: 'daily-status-sweep', pattern: '5 0 * * *' },
  { name: 'aging-task-generator', pattern: '15 0 * * *' },
  { name: 'promise-evaluator', pattern: '20 0 * * *' },
  { name: 'nightly-reconciliation', pattern: '0 2 * * *' },
  { name: 'idempotency-gc', pattern: '0 3 * * *' },
  { name: 'notification-dispatch', pattern: '0 * * * *' }, // hourly — §12.2
] as const;

export type SweepJobName = (typeof SWEEP_SCHEDULE)[number]['name'];
