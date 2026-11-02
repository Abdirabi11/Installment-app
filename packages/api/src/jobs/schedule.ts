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
  // 08:30 — staff bell, §39 (client 2026-11-02: before the branches open).
  // Same scheduler id as before, so the sync moves it in place.
  { name: 'daily-due-reminder', pattern: '30 8 * * *' },
] as const;

export type SweepJobName = (typeof SWEEP_SCHEDULE)[number]['name'];

// Every pattern above is İstanbul wall-clock time (§12.2's "00:05" is
// midnight in İstanbul). Without an explicit zone BullMQ would read them in
// the worker host's own time zone — UTC in the Docker image (03:05
// İstanbul), İstanbul on a developer machine — and the jobs' "today" would
// then depend on where they happen to run.
export const SWEEP_SCHEDULE_TZ = 'Europe/Istanbul';

// The slice of a BullMQ Queue the sync needs — a structural type so the
// sync can be tested against a throwaway queue.
export type JobSchedulerQueue = {
  upsertJobScheduler: (id: string, repeat: { pattern: string; tz: string }, template: { name: string; data: Record<string, never> }) => Promise<unknown>;
  getJobSchedulers: () => Promise<{ key: string }[]>;
  removeJobScheduler: (id: string) => Promise<boolean>;
};

// Makes the queue's schedulers exactly SWEEP_SCHEDULE: one job scheduler per
// entry, keyed by job name (so a changed pattern or zone updates it in
// place rather than adding a second one), and every other scheduler
// removed — including the pre-zone repeatable jobs earlier versions
// registered with queue.add({ repeat }), which would otherwise keep firing
// alongside. Removing one also cancels its already-queued next run.
// Idempotent; runs on every worker start.
export const syncSweepSchedule = async (queue: JobSchedulerQueue): Promise<{ removed: string[] }> => {
  for (const { name, pattern } of SWEEP_SCHEDULE) {
    await queue.upsertJobScheduler(name, { pattern, tz: SWEEP_SCHEDULE_TZ }, { name, data: {} });
  }
  const wanted = new Set<string>(SWEEP_SCHEDULE.map((s) => s.name));
  const removed: string[] = [];
  for (const { key } of await queue.getJobSchedulers()) {
    if (!wanted.has(key)) {
      await queue.removeJobScheduler(key);
      removed.push(key);
    }
  }
  return { removed };
};
