import { describe, expect, it } from 'vitest';

import { SWEEP_SCHEDULE, SWEEP_SCHEDULE_TZ, syncSweepSchedule, type JobSchedulerQueue } from '../src/jobs/schedule.js';

// Part B (client 2026-11-02): the morning staff notifications — Bugün vadesi
// gelen, Vadesi geçti, Ödeme sözü bugün, Görev gecikti and the Muhasebe
// digests — run at 08:30 İstanbul, from ONE scheduler entry upserted by
// name, so a deploy moves the existing 10:00 entry in place rather than
// adding a second one. (The dedupe keys are per day, so the day of the move
// sends nothing twice: see staff-notifications / accounting-digests tests.)
describe('daily-due-reminder schedule', () => {
  it("is exactly one entry: '30 8 * * *', Europe/Istanbul", () => {
    const entries = SWEEP_SCHEDULE.filter((s) => s.name === 'daily-due-reminder');
    expect(entries).toEqual([{ name: 'daily-due-reminder', pattern: '30 8 * * *' }]);
    expect(SWEEP_SCHEDULE_TZ).toBe('Europe/Istanbul');
    expect(new Set(SWEEP_SCHEDULE.map((s) => s.name)).size).toBe(SWEEP_SCHEDULE.length);
  });

  it('the sync upserts it by name over an existing 10:00 scheduler — one scheduler afterwards, at 08:30', async () => {
    const schedulers = new Map<string, { pattern: string; tz: string }>([['daily-due-reminder', { pattern: '0 10 * * *', tz: 'Europe/Istanbul' }]]);
    const queue: JobSchedulerQueue = {
      upsertJobScheduler: async (id, repeat) => {
        schedulers.set(id, repeat);
        return undefined;
      },
      getJobSchedulers: async () => [...schedulers.keys()].map((key) => ({ key })),
      removeJobScheduler: async (id) => schedulers.delete(id),
    };
    const { removed } = await syncSweepSchedule(queue);
    expect(removed).toEqual([]);
    expect([...schedulers.keys()].filter((k) => k === 'daily-due-reminder')).toHaveLength(1);
    expect(schedulers.get('daily-due-reminder')).toEqual({ pattern: '30 8 * * *', tz: 'Europe/Istanbul' });
    expect(schedulers.size).toBe(SWEEP_SCHEDULE.length);
  });
});
