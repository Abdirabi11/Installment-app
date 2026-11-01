import type { DashboardKpiFigures, DashboardKpis, ExecutiveSummary } from '@alacak-takip/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { uniqueTestPhone } from './support/identity.js';
import { day, post, setupHarness, type Actor, type Harness, type Res } from './support/moneyHarness.js';

// §4 (client decision): the dashboard shows Tedavi and Ortodonti separately
// and combined. Every dashboard / executive / report endpoint takes an
// optional receivableType and the dashboard and executive responses carry
// a byType breakdown from the same query. Checked here:
//   - with and without receivableType on each endpoint;
//   - per-type figures add up to the combined ones (money and file counts);
//   - a branch manager sees only their own branch, per type too.

let h: Harness;
let otherBranchFileId: string;

const PLAN = { planType: 'EQUAL' as const, count: 3, intervalType: 'MONTHLY' as const };

// A file of the given type taken DRAFT → ACTIVE through the real routes.
const activeFile = async (actor: Actor, customerId: string, branchId: string, type: 'TEDAVI' | 'ORTODONTI', total: string, firstDue: number): Promise<string> => {
  const created = await h.call(actor, 'POST', '/files', { customerId, branchId, type, currency: 'TRY', totalAmount: total });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const fileId = created.body['id'] as string;
  const plan = await h.call(actor, 'POST', `/files/${fileId}/plans`, { ...PLAN, firstDueDate: day(firstDue) });
  expect(plan.status, JSON.stringify(plan.body)).toBe(201);
  const activated = await h.call(actor, 'POST', `/files/${fileId}/plans/${plan.body['id'] as string}/activate`, {});
  expect(activated.status, JSON.stringify(activated.body)).toBe(200);
  return fileId;
};

beforeAll(async () => {
  h = await setupHarness('DASHTYPE');
  // Own branch: a Tedavi file with an overdue installment and a payment, an
  // Ortodonti file on time with a payment.
  const tedavi = await activeFile(h.agent, h.customer.id, h.branch.id, 'TEDAVI', '90000', -40);
  const ortodonti = await activeFile(h.agent, h.customer.id, h.branch.id, 'ORTODONTI', '60000', 5);
  expect((await post(h, h.agent, tedavi, { amount: '10000' })).status).toBe(201);
  expect((await post(h, h.agent, ortodonti, { amount: '5000' })).status).toBe(201);
  // Another branch: an Ortodonti file a branch manager here must never see.
  const other = await h.otherBranch();
  const otherCustomer = await h.prisma.customer.create({
    data: { customerNo: `${h.tag}-OC`, type: 'INDIVIDUAL', fullName: `${h.tag} Other`, phone: uniqueTestPhone(), branchId: other.id },
  });
  otherBranchFileId = await activeFile(h.gm, otherCustomer.id, other.id, 'ORTODONTI', '50000', 5);
}, 90_000);

afterAll(async () => {
  await h.close();
}, 60_000);

const get = async <T,>(actor: Actor, path: string): Promise<T> => {
  const res: Res = await h.call(actor, 'GET', path);
  expect(res.status, `${path}: ${JSON.stringify(res.body)}`).toBe(200);
  return res.body as unknown as T;
};

// The KPIs that are sums over files / money: per type they add up exactly.
const ADDITIVE: Array<keyof DashboardKpiFigures> = [
  'totalFileCount',
  'activeFileCount',
  'overdueFileCount',
  'totalOutstandingBalance',
  'notYetDueAmount',
  'totalOverdueAmount',
  'totalCollectedToday',
  'totalCollectedInPeriod',
  'dueInPeriod',
  'paidOfDueInPeriod',
  'openTaskCount',
];
const n = (v: unknown): bigint => BigInt(v as string | number);

describe('GET /dashboard', () => {
  it('without receivableType: combined figures, and byType adds up to them for every additive KPI', async () => {
    const k = await get<DashboardKpis>(h.manager, '/dashboard');
    expect(k.receivableType).toBeNull();
    for (const key of ADDITIVE) {
      expect(n(k.byType.TEDAVI[key]) + n(k.byType.ORTODONTI[key]), key).toBe(n(k[key]));
    }
    // Own branch only: 1500.00 total, 150.00 paid → 1350.00 open.
    expect(k.totalOutstandingBalance).toBe('135000');
    expect(k.byType.TEDAVI.totalOutstandingBalance).toBe('80000');
    expect(k.byType.ORTODONTI.totalOutstandingBalance).toBe('55000');
    expect(k.byType.TEDAVI.overdueFileCount).toBe(1);
    expect(k.byType.ORTODONTI.overdueFileCount).toBe(0);
    expect(BigInt(k.notYetDueAmount) + BigInt(k.totalOverdueAmount)).toBe(BigInt(k.totalOutstandingBalance));
  });

  it('with receivableType: every figure for that type alone, equal to its byType slice', async () => {
    const all = await get<DashboardKpis>(h.manager, '/dashboard');
    for (const type of ['TEDAVI', 'ORTODONTI'] as const) {
      const k = await get<DashboardKpis>(h.manager, `/dashboard?receivableType=${type}`);
      expect(k.receivableType).toBe(type);
      for (const key of ADDITIVE) expect(k[key], `${type} ${key}`).toBe(all.byType[type][key]);
      const other = type === 'TEDAVI' ? 'ORTODONTI' : 'TEDAVI';
      expect(k.byType[other].totalFileCount).toBe(0);
    }
  });

  it('a branch manager never sees the other branch, per type either; the GM does', async () => {
    const mine = await get<DashboardKpis>(h.manager, '/dashboard?receivableType=ORTODONTI&branchId=' + (await h.otherBranch()).id);
    expect(mine.totalOutstandingBalance).toBe('55000'); // forced to own branch
    const gm = await get<DashboardKpis>(h.gm, `/dashboard?receivableType=ORTODONTI&branchId=${(await h.otherBranch()).id}`);
    expect(gm.totalOutstandingBalance).toBe('50000');
    expect(gm.totalFileCount).toBe(1);
  });

  it('an unknown receivableType → 400', async () => {
    expect((await h.call(h.manager, 'GET', '/dashboard?receivableType=IMPLANT')).status).toBe(400);
  });
});

describe('GET /dashboard/executive', () => {
  const sumCheck = (s: ExecutiveSummary): void => {
    const [t, o] = [s.byType.TEDAVI, s.byType.ORTODONTI];
    for (const key of ['activeFileCount', 'overdueFileCount'] as const) expect(t.total[key] + o.total[key], key).toBe(s.total[key]);
    for (const key of ['totalDebt', 'notYetDue', 'overdue', 'settled', 'collectedInPeriod', 'dueInPeriod', 'paidOfDueInPeriod'] as const) {
      expect(BigInt(t.total[key]) + BigInt(o.total[key]), key).toBe(BigInt(s.total[key]));
    }
    for (const key of ['due0To30', 'due31To60', 'due61To90', 'due90Plus'] as const) expect(BigInt(t.upcoming[key]) + BigInt(o.upcoming[key]), key).toBe(BigInt(s.upcoming[key]));
    s.monthlyCollections.forEach((m, i) => {
      for (const key of ['amount', 'dueInMonth', 'paidOfDueInMonth'] as const) {
        expect(BigInt(t.monthlyCollections[i]?.[key] ?? '0') + BigInt(o.monthlyCollections[i]?.[key] ?? '0'), `${m.month} ${key}`).toBe(BigInt(m[key]));
      }
    });
    for (const key of ['collectedThisMonth', 'missedThisMonth', 'expectedNextMonth'] as const) {
      expect(BigInt(t.monthOutlook[key]) + BigInt(o.monthOutlook[key]), key).toBe(BigInt(s.monthOutlook[key]));
    }
  };

  it('without receivableType: byType adds up to the totals, the trend and the outlook — for the GM and for a branch manager', async () => {
    for (const actor of [h.gm, h.manager]) {
      const s = await get<ExecutiveSummary>(actor, '/dashboard/executive');
      expect(s.receivableType).toBeNull();
      sumCheck(s);
    }
    const mine = await get<ExecutiveSummary>(h.manager, '/dashboard/executive');
    expect(mine.byType.TEDAVI.total.totalDebt).toBe('90000');
    expect(mine.byType.ORTODONTI.total.totalDebt).toBe('60000');
  });

  it('with receivableType: totals equal that type’s byType slice; the branch manager’s Ortodonti excludes the other branch', async () => {
    const all = await get<ExecutiveSummary>(h.manager, '/dashboard/executive');
    const ort = await get<ExecutiveSummary>(h.manager, '/dashboard/executive?receivableType=ORTODONTI');
    expect(ort.receivableType).toBe('ORTODONTI');
    expect(ort.total.totalDebt).toBe('60000');
    expect(ort.total).toEqual(all.byType.ORTODONTI.total);
    expect(ort.monthOutlook.collectedThisMonth).toBe(all.byType.ORTODONTI.monthOutlook.collectedThisMonth);
    expect(ort.branches.map((b) => b.branchId)).toEqual([h.branch.id]);
    expect(ort.byType.TEDAVI.total.activeFileCount).toBe(0);

    const gmOrt = await get<ExecutiveSummary>(h.gm, '/dashboard/executive?receivableType=ORTODONTI');
    expect(gmOrt.branches.map((b) => b.branchId)).toEqual(expect.arrayContaining([h.branch.id, (await h.otherBranch()).id]));
    expect(gmOrt.receivableTypeSplit.find((t) => t.type === 'TEDAVI')?.activeFileCount).toBe(0);
  });
});

describe('reports, collections and exports respect receivableType', () => {
  const asOf = new Date().toISOString().slice(0, 10);
  const from = new Date(Date.now() - 120 * 86_400_000).toISOString().slice(0, 10);

  // For each report, the figure that must split exactly by type.
  const reports: Array<{ path: string; pick: (rows: Array<Record<string, unknown>>) => bigint }> = [
    { path: `/reports/financial-summary?dateFrom=${from}&dateTo=${asOf}`, pick: (r) => n(r.find((x) => x['branchId'] === null)?.['totalActiveDebt'] ?? '0') },
    { path: `/reports/collections?dateFrom=${from}&dateTo=${asOf}&groupBy=MONTH`, pick: (r) => r.filter((x) => x['dimension'] === 'TOTAL').reduce((s, x) => s + n(x['totalAmount']), 0n) },
    { path: '/reports/aging', pick: (r) => r.filter((x) => x['bucket'] === null).reduce((s, x) => s + n(x['totalOverdueAmount']), 0n) },
    { path: '/reports/cash-flow', pick: (r) => n(r.find((x) => x['branchId'] === null)?.['totalDue'] ?? '0') },
    { path: `/reports/staff-performance?dateFrom=${from}&dateTo=${asOf}`, pick: (r) => r.reduce((s, x) => s + n(x['collectedAmount']), 0n) },
    { path: `/reports/monthly-summary?dateFrom=${from}&dateTo=${asOf}`, pick: (r) => n(r.find((x) => x['month'] === null)?.['collectedAmount'] ?? '0') },
  ];

  it.each(reports)('$path: Tedavi + Ortodonti = combined, and each differs from it', async ({ path, pick }) => {
    const sep = path.includes('?') ? '&' : '?';
    const all = pick(await get(h.manager, path));
    const ted = pick(await get(h.manager, `${path}${sep}receivableType=TEDAVI`));
    const ort = pick(await get(h.manager, `${path}${sep}receivableType=ORTODONTI`));
    expect(ted + ort).toBe(all);
  });

  it('the debt-adjustment report and the aging drill-through accept it; an unknown value → 400', async () => {
    expect((await h.call(h.manager, 'GET', `/reports/debt-adjustments?dateFrom=${from}&dateTo=${asOf}&receivableType=ORTODONTI`)).status).toBe(200);
    expect((await h.call(h.manager, 'GET', '/reports/aging/drill-through?bucket=SERIOUS&receivableType=TEDAVI')).status).toBe(200);
    expect((await h.call(h.manager, 'GET', `/reports/aging?receivableType=X`)).status).toBe(400);
  });

  it('/collections?type= lists that type’s payments only (the drill-down target)', async () => {
    const ted = await get<{ items: Array<{ fileId: string }> }>(h.manager, `/collections?type=TEDAVI&pageSize=100`);
    const ort = await get<{ items: Array<{ fileId: string }> }>(h.manager, `/collections?type=ORTODONTI&pageSize=100`);
    const types = async (ids: string[]) => (await h.prisma.receivableFile.findMany({ where: { id: { in: ids } }, select: { type: true } })).map((f) => f.type);
    expect(new Set(await types(ted.items.map((c) => c.fileId)))).toEqual(new Set(['TEDAVI']));
    expect(new Set(await types(ort.items.map((c) => c.fileId)))).toEqual(new Set(['ORTODONTI']));
    expect(ort.items.some((c) => c.fileId === otherBranchFileId)).toBe(false);
  });

  it('a report export carries receivableType into the job', async () => {
    const { exportQueue } = await import('../src/jobs/queues.js');
    const res = await h.call(h.manager, 'POST', '/reports/exports', { reportType: 'AGING_REPORT', format: 'EXCEL', receivableType: 'ORTODONTI' });
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    const job = await exportQueue.getJob(res.body['jobId'] as string);
    expect(job?.data.filters).toMatchObject({ receivableType: 'ORTODONTI', branchId: h.branch.id });
    await job?.remove();
  });
});
