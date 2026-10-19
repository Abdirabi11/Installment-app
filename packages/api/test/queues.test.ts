import './setup-env.js';

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { afterAll, describe, expect, it } from 'vitest';

import { attachFailureHandling } from '../src/jobs/failures.js';
import { DEFAULT_JOB_OPTIONS } from '../src/jobs/queueOptions.js';
import * as queues from '../src/jobs/queues.js';
import { jobFailuresTotal, jobsDeadLetteredTotal } from '../src/observability/metrics.js';

// §12.2 retry policy, against live Redis.
const redisUrl = /^REDIS_URL="?(.*?)"?$/m.exec(readFileSync(fileURLToPath(new URL('../.env', import.meta.url)), 'utf-8'))?.[1] ?? 'redis://localhost:6379';
const TAG = `qtest-${Date.now()}`;
const connections: Redis[] = [];
const conn = (): Redis => {
  const c = new Redis(redisUrl, { maxRetriesPerRequest: null });
  connections.push(c);
  return c;
};

afterAll(async () => {
  await Promise.all(Object.values(queues).filter((q): q is Queue => q instanceof Queue).map((q) => q.close()));
  await Promise.all(connections.map((c) => c.quit()));
});

describe('queue defaults', () => {
  it('every work queue retries 3 times with exponential backoff and keeps failed jobs', () => {
    const all = Object.values(queues).filter((q): q is Queue => q instanceof Queue && q.name !== 'dead-letter');
    expect(all.map((q) => q.name).sort()).toEqual(['forensic', 'notification', 'promise', 'report-export', 'risk', 'sweep', 'task', 'webhook']);
    for (const q of all) {
      expect(q.defaultJobOptions, q.name).toMatchObject({ attempts: 3, backoff: { type: 'exponential' }, removeOnFail: false });
    }
    expect(DEFAULT_JOB_OPTIONS.backoff.delay).toBeGreaterThan(0);
  });
});

describe('dead-letter queue', () => {
  it('a job that fails every attempt is retried, then dead-lettered with its reason; every failure is counted', async () => {
    const queueName = `${TAG}-work`;
    const work = new Queue(queueName, { connection: conn(), defaultJobOptions: { ...DEFAULT_JOB_OPTIONS, backoff: { type: 'exponential', delay: 10 } } });
    const dlq = new Queue<queues.DeadLetterJob>(`${TAG}-dlq`, { connection: conn() });
    let runs = 0;
    const worker = new Worker(
      queueName,
      async () => {
        runs += 1;
        throw new Error('provider exploded');
      },
      { connection: conn() },
    );
    attachFailureHandling(worker, dlq);
    const value = async (c: typeof jobFailuresTotal): Promise<number> =>
      (await c.get()).values.find((v) => v.labels['queue'] === queueName)?.value ?? 0;

    try {
      await work.add('boom', { orderId: 42 }, { jobId: 'job-42' });
      const deadline = Date.now() + 15_000;
      while ((await dlq.count()) === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));

      expect(runs).toBe(3);
      const [dead] = await dlq.getJobs(['waiting', 'delayed', 'paused']);
      expect(dead?.data).toMatchObject({ queue: queueName, name: 'boom', jobId: 'job-42', data: { orderId: 42 }, failedReason: 'provider exploded', attemptsMade: 3 });
      expect(dead?.id).toBe(`dlq-${queueName}-job-42`);
      expect(await value(jobFailuresTotal)).toBe(3);
      expect(await value(jobsDeadLetteredTotal)).toBe(1);
      // The original stays in the failed set as evidence.
      expect((await work.getJob('job-42'))?.failedReason).toBe('provider exploded');

    } finally {
      // Always, so a failing run never leaves test queues behind in Redis.
      await worker.close();
      await work.obliterate({ force: true });
      await dlq.obliterate({ force: true });
      await work.close();
      await dlq.close();
    }
  }, 30_000);
});
