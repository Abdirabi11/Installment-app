import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createActiveFile, day, iso, post, setupHarness, type Harness } from './support/moneyHarness.js';

// Client requests after the beta pitch, through the real app:
//  - the patient's name beside every file and collection (list + detail),
//  - files searchable by patient name,
//  - GET /reports/monthly-summary (figures are pinned in
//    monthly-summary.repository.test.ts; here: scope, validation, wiring).

let h: Harness;
let customerName: string;

beforeAll(async () => {
  h = await setupHarness('PNAME');
}, 60_000);

beforeEach(async () => {
  await h.resetRateLimits();
  await h.freshCustomer();
  const c = await h.prisma.customer.findUniqueOrThrow({ where: { id: h.customer.id }, select: { fullName: true } });
  customerName = c.fullName;
});

afterAll(async () => {
  await h.close();
}, 60_000);

const oneFile = () => createActiveFile(h, '120000', { planType: 'EQUAL', count: 2, intervalType: 'MONTHLY', firstDueDate: day(-3) });

describe('patient name on files', () => {
  it('list and detail carry customerName next to fileNo', async () => {
    const file = await oneFile();
    const detail = await h.call(h.agent, 'GET', `/files/${file.fileId}`);
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({ customerId: h.customer.id, customerName });

    const list = await h.call(h.agent, 'GET', `/files?customerId=${h.customer.id}`);
    expect(list.status).toBe(200);
    expect(list.body['items']).toEqual([expect.objectContaining({ id: file.fileId, customerName })]);
  });

  it('a newly created file answers with customerName too', async () => {
    const res = await h.call(h.agent, 'POST', '/files', { customerId: h.customer.id, branchId: h.branch.id, type: 'TEDAVI', currency: 'TRY', totalAmount: '50000' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body['customerName']).toBe(customerName);
  });

  it('q finds a file by part of the patient name (case-insensitive) as well as by file number', async () => {
    const file = await oneFile();
    const fileNo = (await h.call(h.agent, 'GET', `/files/${file.fileId}`)).body['fileNo'] as string;
    // The harness names customers "<tag> Customer <n>": search the unique tail.
    const tail = customerName.split(' ').slice(-2).join(' ').toUpperCase();
    const byName = await h.call(h.agent, 'GET', `/files?q=${encodeURIComponent(`${h.tag} ${tail}`.toLowerCase())}`);
    expect((byName.body['items'] as Array<{ id: string }>).map((f) => f.id)).toContain(file.fileId);
    const byNo = await h.call(h.agent, 'GET', `/files?q=${encodeURIComponent(fileNo)}`);
    expect((byNo.body['items'] as Array<{ id: string }>).map((f) => f.id)).toEqual([file.fileId]);
  });
});

describe('patient name on collections', () => {
  it('list and detail carry customerName and fileNo', async () => {
    const file = await oneFile();
    const posted = await post(h, h.agent, file.fileId, { amount: '60000' });
    expect(posted.status, JSON.stringify(posted.body)).toBe(201);
    const fileNo = (await h.call(h.agent, 'GET', `/files/${file.fileId}`)).body['fileNo'];

    const list = await h.call(h.agent, 'GET', `/collections?fileId=${file.fileId}`);
    expect(list.status).toBe(200);
    expect(list.body['items']).toEqual([expect.objectContaining({ id: posted.body['id'], customerName, fileNo })]);

    const detail = await h.call(h.agent, 'GET', `/collections/${posted.body['id'] as string}`);
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({ customerName, fileNo });
  });
});

describe('GET /reports/monthly-summary', () => {
  const range = (from: string, to: string) => `/reports/monthly-summary?dateFrom=${from}&dateTo=${to}`;

  it('an agent gets their own portfolio, whole months, with a total row', async () => {
    // Due today, so the paid installment falls in the month queried below
    // (oneFile's day(-3) is last month on the 1st–3rd of a month).
    const file = await createActiveFile(h, '120000', { planType: 'EQUAL', count: 2, intervalType: 'MONTHLY', firstDueDate: day(0) });
    expect((await post(h, h.agent, file.fileId, { amount: '10000' })).status).toBe(201);
    const t = day(0);
    // A single day is widened to its whole month (wholeMonthRange).
    const res = await h.call(h.agent, 'GET', range(iso(t).slice(0, 10), iso(t).slice(0, 10)));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const rows = res.body as unknown as Array<{ month: string | null; collectedAmount: string }>;
    expect(rows.at(-1)?.month).toBeNull();
    expect(rows).toHaveLength(2);
    expect(rows[0]?.month).toBe(`${t.year}-${String(t.month).padStart(2, '0')}`);
    expect(BigInt(rows.at(-1)?.collectedAmount ?? '0')).toBeGreaterThanOrEqual(10000n);
  });

  it('422 DATE_RANGE_INVERTED and DATE_RANGE_TOO_LONG; 36 months is fine', async () => {
    const inverted = await h.call(h.agent, 'GET', range('2026-10-01', '2026-09-30'));
    expect(inverted.status).toBe(422);
    expect(inverted.body.error?.code).toBe('DATE_RANGE_INVERTED');
    const tooLong = await h.call(h.agent, 'GET', range('2023-10-01', '2026-10-31'));
    expect(tooLong.status).toBe(422);
    expect(tooLong.body.error?.code).toBe('DATE_RANGE_TOO_LONG');
    const max = await h.call(h.agent, 'GET', range('2023-11-01', '2026-10-31'));
    expect(max.status).toBe(200);
    expect((max.body as unknown as unknown[]).length).toBe(37); // 36 months + total
  });

  it('400 without a date range', async () => {
    expect((await h.call(h.agent, 'GET', '/reports/monthly-summary')).status).toBe(400);
  });

  it('a too-long export is refused at request time (422), not after the 202', async () => {
    const res = await h.call(h.agent, 'POST', '/reports/exports', { reportType: 'MONTHLY_SUMMARY', format: 'CSV', dateFrom: '2020-01-01', dateTo: '2026-10-31' });
    expect(res.status).toBe(422);
    expect(res.body.error?.code).toBe('DATE_RANGE_TOO_LONG');
  });
});
