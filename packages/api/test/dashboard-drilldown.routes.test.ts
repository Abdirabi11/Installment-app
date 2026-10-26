import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createActiveFile, day, post, setupHarness, type Harness } from './support/moneyHarness.js';

// The dashboard's click-through filters: /files health / agingBucket /
// staffId and /collections staffId. A chart segment must open a list of
// exactly the records it counts, so the list is checked against the
// executive summary itself.
let h: Harness;
let overdueFile: string; // installments 40 and 10 days late → SERIOUS and FOLLOW_UP
let onTimeFile: string; // all installments in the future
let completedFile: string; // paid off → not active

beforeAll(async () => {
  h = await setupHarness('DRILL');
  ({ fileId: overdueFile } = await createActiveFile(h, '100000', {
    planType: 'CUSTOM',
    count: 2,
    intervalType: 'MONTHLY',
    firstDueDate: day(-40),
    customLines: [
      { dueDate: day(-40), amount: '50000' },
      { dueDate: day(-10), amount: '50000' },
    ],
  }));
  ({ fileId: onTimeFile } = await createActiveFile(h, '60000', {
    planType: 'CUSTOM',
    count: 2,
    intervalType: 'MONTHLY',
    firstDueDate: day(15),
    customLines: [
      { dueDate: day(15), amount: '30000' },
      { dueDate: day(45), amount: '30000' },
    ],
  }));
  ({ fileId: completedFile } = await createActiveFile(h, '10000', { planType: 'CUSTOM', count: 1, intervalType: 'MONTHLY', firstDueDate: day(-2), customLines: [{ dueDate: day(-2), amount: '10000' }] }));
  const paid = await post(h, h.agent, completedFile, { amount: '10000' });
  expect(paid.status, JSON.stringify(paid.body)).toBe(201);
  const partial = await post(h, h.agent, onTimeFile, { amount: '5000' });
  expect(partial.status, JSON.stringify(partial.body)).toBe(201);

  const { redis } = await import('../src/redis.js');
  const stale = await redis.keys('dashboard:v1:ALL:executive:*');
  if (stale.length > 0) await redis.del(...stale);
}, 120_000);

afterAll(async () => {
  await h.close();
}, 60_000);

const ids = async (path: string, actor = h.accounting): Promise<string[]> => {
  const res = await h.call(actor, 'GET', path);
  expect(res.status, `${path} ${JSON.stringify(res.body)}`).toBe(200);
  return (res.body['items'] as Array<{ id: string }>).map((i) => i.id).sort();
};
const files = (q: string) => ids(`/files?branchId=${h.branch.id}&pageSize=100&${q}`);

describe('/files health and agingBucket', () => {
  it('health=OVERDUE and health=ON_TIME split the active files; a completed file is in neither', async () => {
    expect(await files('health=OVERDUE')).toEqual([overdueFile]);
    expect(await files('health=ON_TIME')).toEqual([onTimeFile]);
    expect(await files('')).toEqual([overdueFile, onTimeFile, completedFile].sort());
  });

  it('agingBucket lists the files with an overdue installment in that bucket', async () => {
    expect(await files('agingBucket=FOLLOW_UP')).toEqual([overdueFile]); // 10 days late
    expect(await files('agingBucket=SERIOUS')).toEqual([overdueFile]); // 40 days late
    expect(await files('agingBucket=EARLY')).toEqual([]);
    expect(await files('agingBucket=CRITICAL')).toEqual([]);
    expect(await files('agingBucket=LEGAL_CANDIDATE')).toEqual([]);
    expect(await files('health=OVERDUE&agingBucket=SERIOUS')).toEqual([overdueFile]);
  });

  it('opens exactly the files the executive summary counts for the branch', async () => {
    const res = await h.call(h.accounting, 'GET', '/dashboard/executive');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const branch = (res.body['branches'] as Array<{ branchId: string; activeFileCount: number; overdueFileCount: number }>).find((b) => b.branchId === h.branch.id);
    expect(branch).toBeDefined();
    expect((await files('health=OVERDUE')).length).toBe(branch?.overdueFileCount);
    expect((await files('health=OVERDUE')).length + (await files('health=ON_TIME')).length).toBe(branch?.activeFileCount);
  });

  it('rejects an unknown bucket and agingBucket with health=ON_TIME', async () => {
    for (const bad of ['agingBucket=8-30', 'health=LATE', 'agingBucket=EARLY&health=ON_TIME', 'staffId=nope']) {
      expect((await h.call(h.accounting, 'GET', `/files?${bad}`)).status, bad).toBe(400);
    }
  });
});

describe('staffId', () => {
  it('/files: the assigned agent', async () => {
    expect(await files(`staffId=${h.agent.id}`)).toEqual([overdueFile, onTimeFile, completedFile].sort());
    expect(await files(`staffId=${h.manager.id}`)).toEqual([]);
  });

  it('/collections: who posted the payment', async () => {
    const byAgent = await ids(`/collections?branchId=${h.branch.id}&staffId=${h.agent.id}&pageSize=100`);
    expect(byAgent.length).toBe(2);
    expect(await ids(`/collections?branchId=${h.branch.id}&staffId=${h.manager.id}&pageSize=100`)).toEqual([]);
  });

  it('narrows a branch manager inside their own scope, never past it', async () => {
    expect(await ids(`/files?staffId=${h.agent.id}&pageSize=100`, h.manager)).toEqual([overdueFile, onTimeFile, completedFile].sort());
    expect(await ids(`/files?staffId=${h.accounting.id}&pageSize=100`, h.manager)).toEqual([]);
  });
});
