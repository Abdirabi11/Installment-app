



export const SWEEP_SCHEDULE = [
  { name: 'daily-status-sweep', pattern: '5 0 * * *' },
  { name: 'aging-task-generator', pattern: '15 0 * * *' },
  { name: 'promise-evaluator', pattern: '20 0 * * *' },
  { name: 'nightly-reconciliation', pattern: '0 2 * * *' },
  { name: 'idempotency-gc', pattern: '0 3 * * *' },
  { name: 'notification-dispatch', pattern: '0 * * * *' }, 
  { name: 'daily-due-reminder', pattern: '0 10 * * *' }, 
] as const;

export type SweepJobName = (typeof SWEEP_SCHEDULE)[number]['name'];






export const SWEEP_SCHEDULE_TZ = 'Europe/Istanbul';



export type JobSchedulerQueue = {
  upsertJobScheduler: (id: string, repeat: { pattern: string; tz: string }, template: { name: string; data: Record<string, never> }) => Promise<unknown>;
  getJobSchedulers: () => Promise<{ key: string }[]>;
  removeJobScheduler: (id: string) => Promise<boolean>;
};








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
