import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createActiveFile, day, post, setupHarness, type Harness } from './support/moneyHarness.js';

// GET /collections?cancelled=… — a query-string boolean is exactly "true"
// or "false". It used to be z.coerce.boolean(), i.e. Boolean("false") ===
// true: asking for live collections returned the cancelled ones.
let h: Harness;
let fileId: string;
let liveId: string;
let cancelledId: string;

beforeAll(async () => {
  h = await setupHarness('CLIST');
  const file = await createActiveFile(h, '90000', { planType: 'EQUAL', count: 3, intervalType: 'MONTHLY', firstDueDate: day(10) });
  fileId = file.fileId;
  liveId = (await post(h, h.agent, fileId, { amount: '10000' })).body['id'] as string;
  cancelledId = (await post(h, h.agent, fileId, { amount: '5000' })).body['id'] as string;
  const undo = await h.call(h.accounting, 'POST', `/collections/${cancelledId}/cancel`, { reason: 'Yanlış tutar' });
  expect(undo.status, JSON.stringify(undo.body)).toBe(200);
}, 60_000);

afterAll(async () => {
  await h.close();
}, 60_000);

const ids = async (query: string): Promise<string[]> => {
  const res = await h.call(h.agent, 'GET', `/collections?fileId=${fileId}${query}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return (res.body['items'] as Array<{ id: string }>).map((c) => c.id).sort();
};

describe('GET /collections cancelled filter', () => {
  it('cancelled=false → only live collections', async () => {
    expect(await ids('&cancelled=false')).toEqual([liveId]);
  });

  it('cancelled=true → only cancelled collections', async () => {
    expect(await ids('&cancelled=true')).toEqual([cancelledId]);
  });

  it('no filter → both', async () => {
    expect(await ids('')).toEqual([liveId, cancelledId].sort());
  });

  it('anything else is refused, not guessed', async () => {
    for (const v of ['0', 'no', 'FALSE', '']) {
      expect((await h.call(h.agent, 'GET', `/collections?fileId=${fileId}&cancelled=${v}`)).status, v).toBe(400);
    }
  });
});
