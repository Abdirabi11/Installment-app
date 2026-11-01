import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { uniqueTestPhone } from './support/identity.js';

// This suite is a real-database integration test, by design — §16's report
// queries are raw SQL with GROUPING SETS/FILTER aggregates; no ORM mock or
// pure-function extraction can verify Postgres actually groups and sums the
// rows correctly. It runs against the same local dev Postgres every other
// sprint's live verification has used (see packages/api/.env), not a mock.
//
// setup-env.ts (this project's global vitest setup) defaults DATABASE_URL to
// a fake placeholder so the rest of the suite never needs a live database.
// This file overrides that default with the real one from .env *before*
// dynamically importing db.ts, so PrismaClient is constructed against the
// real database — a plain top-level `import` would run too late (module
// evaluation happens before this file's own body).
const envPath = fileURLToPath(new URL('../.env', import.meta.url));
const envContent = readFileSync(envPath, 'utf-8');
const match = /^DATABASE_URL="?(.*?)"?$/m.exec(envContent);
if (!match?.[1]) {
  throw new Error('reports.repository.test.ts requires a real DATABASE_URL in packages/api/.env to run against');
}
process.env['DATABASE_URL'] = process.env['TEST_DATABASE_URL'] ?? match[1]; // TEST_DATABASE_URL: run against a separate test database

let prisma: PrismaClient;
let reports: typeof import('../src/repositories/sql/reports.repository.js');

const FIXTURE_TAG = `RPT-${Date.now()}`;
const today = new Date();
const daysAgo = (n: number) => new Date(today.getTime() - n * 86_400_000);
const daysFromNow = (n: number) => new Date(today.getTime() + n * 86_400_000);
// "Today" for the point-in-time queries, injected (production passes the
// İstanbul day). The fixtures' due dates are stored as the UTC day of
// daysAgo(n), so the matching asOf is today's UTC day — independent of the
// clock and of the database session's TimeZone.
const asOf = new Date(today.toISOString().slice(0, 10));
const dateFrom = daysAgo(90);
const dateTo = daysFromNow(90);

let branchA: { id: string };
let branchB: { id: string };
let userA: { id: string };
let userB: { id: string };
let customerA: { id: string };
let customerB: { id: string };
let fileA: { id: string };
let fileB: { id: string };
let installmentA2Id: string;

beforeAll(async () => {
  ({ prisma } = await import('../src/db.js'));
  reports = await import('../src/repositories/sql/reports.repository.js');

  branchA = await prisma.branch.create({ data: { code: `${FIXTURE_TAG}-A`, name: `${FIXTURE_TAG} Branch A` } });
  branchB = await prisma.branch.create({ data: { code: `${FIXTURE_TAG}-B`, name: `${FIXTURE_TAG} Branch B` } });

  userA = await prisma.user.create({
    data: { email: `${FIXTURE_TAG}-a@example.com`, passwordHash: 'x', fullName: 'Staff A', role: 'COLLECTION_AGENT', branchId: branchA.id },
  });
  userB = await prisma.user.create({
    data: { email: `${FIXTURE_TAG}-b@example.com`, passwordHash: 'x', fullName: 'Staff B', role: 'COLLECTION_AGENT', branchId: branchB.id },
  });

  customerA = await prisma.customer.create({
    data: { customerNo: `${FIXTURE_TAG}-CA`, type: 'INDIVIDUAL', fullName: 'Customer A', phone: uniqueTestPhone(), branchId: branchA.id, assignedUserId: userA.id },
  });
  customerB = await prisma.customer.create({
    data: { customerNo: `${FIXTURE_TAG}-CB`, type: 'INDIVIDUAL', fullName: 'Customer B', phone: uniqueTestPhone(), branchId: branchB.id, assignedUserId: userB.id },
  });

  fileA = await prisma.receivableFile.create({
    data: {
      fileNo: `${FIXTURE_TAG}-FA`, customerId: customerA.id, branchId: branchA.id, assignedUserId: userA.id,
      type: 'TEDAVI', currency: 'TRY', totalAmount: '2400.00', status: 'ACTIVE',
    },
  });
  fileB = await prisma.receivableFile.create({
    data: {
      fileNo: `${FIXTURE_TAG}-FB`, customerId: customerB.id, branchId: branchB.id, assignedUserId: userB.id,
      type: 'TEDAVI', currency: 'TRY', totalAmount: '800.00', status: 'ACTIVE',
    },
  });

  const planA = await prisma.installmentPlan.create({
    data: { fileId: fileA.id, version: 1, planType: 'EQUAL', intervalType: 'MONTHLY', installmentCount: 4, status: 'ACTIVE', activatedAt: today },
  });
  const planB = await prisma.installmentPlan.create({
    data: { fileId: fileB.id, version: 1, planType: 'EQUAL', intervalType: 'MONTHLY', installmentCount: 2, status: 'ACTIVE', activatedAt: today },
  });

  // Branch A: i1 fully paid (excluded from overdue/cashflow), i2 5 days
  // overdue -> EARLY bucket, i3 40 days overdue, partially paid -> SERIOUS
  // bucket, i4 due in 20 days (not yet due) -> cash-flow 0-30 bucket.
  await prisma.installment.create({ data: { planId: planA.id, seq: 1, dueDate: daysAgo(60), amount: '1000.00', paidAmount: '1000.00', status: 'PAID' } });
  const i2 = await prisma.installment.create({ data: { planId: planA.id, seq: 2, dueDate: daysAgo(5), amount: '300.00', paidAmount: '0.00', status: 'OVERDUE' } });
  await prisma.installment.create({ data: { planId: planA.id, seq: 3, dueDate: daysAgo(40), amount: '700.00', paidAmount: '200.00', status: 'PARTIAL_OVERDUE' } });
  await prisma.installment.create({ data: { planId: planA.id, seq: 4, dueDate: daysFromNow(20), amount: '400.00', paidAmount: '0.00', status: 'PENDING' } });

  // Branch B: j1 65 days overdue -> CRITICAL bucket, j2 due in 45 days ->
  // cash-flow 31-60 bucket.
  await prisma.installment.create({ data: { planId: planB.id, seq: 1, dueDate: daysAgo(65), amount: '200.00', paidAmount: '0.00', status: 'OVERDUE' } });
  await prisma.installment.create({ data: { planId: planB.id, seq: 2, dueDate: daysFromNow(45), amount: '600.00', paidAmount: '0.00', status: 'PENDING' } });

  // Branch A collections: 250 CASH + 150 TRANSFER = 400 by userA.
  await prisma.collection.create({ data: { receiptNo: `${FIXTURE_TAG}-C1`, fileId: fileA.id, customerId: customerA.id, amount: '250.00', currency: 'TRY', paidAt: daysAgo(3), method: 'CASH', createdById: userA.id } });
  await prisma.collection.create({ data: { receiptNo: `${FIXTURE_TAG}-C2`, fileId: fileA.id, customerId: customerA.id, amount: '150.00', currency: 'TRY', paidAt: daysAgo(3), method: 'TRANSFER', createdById: userA.id } });
  // Branch B collection: 500 TRANSFER by userB.
  await prisma.collection.create({ data: { receiptNo: `${FIXTURE_TAG}-C3`, fileId: fileB.id, customerId: customerB.id, amount: '500.00', currency: 'TRY', paidAt: daysAgo(2), method: 'TRANSFER', createdById: userB.id } });

  installmentA2Id = i2.id;
}, 30_000);

afterAll(async () => {
  await prisma.collection.deleteMany({ where: { fileId: { in: [fileA.id, fileB.id] } } });
  await prisma.installment.deleteMany({ where: { plan: { fileId: { in: [fileA.id, fileB.id] } } } });
  await prisma.installmentPlan.deleteMany({ where: { fileId: { in: [fileA.id, fileB.id] } } });
  await prisma.receivableFile.deleteMany({ where: { id: { in: [fileA.id, fileB.id] } } });
  await prisma.customer.deleteMany({ where: { id: { in: [customerA.id, customerB.id] } } });
  await prisma.user.deleteMany({ where: { id: { in: [userA.id, userB.id] } } });
  await prisma.branch.deleteMany({ where: { id: { in: [branchA.id, branchB.id] } } });
  await prisma.$disconnect();
});

describe('reports.repository — getFinancialSummary', () => {
  it('scopes totals to the requested branch and never leaks other branches in', async () => {
    const rowsA = await reports.getFinancialSummary(dateFrom, dateTo, branchA.id);
    expect(rowsA).toHaveLength(2); // one branch row + one grand-total row, both scoped to branchA by the filter
    const branchRow = rowsA.find((r) => r.branchId === branchA.id);
    expect(branchRow).toBeDefined();
    expect(branchRow?.totalOverdue).toBe('80000'); // 300 + 500 = 800.00 TRY = 80000 kuruş
    expect(branchRow?.totalCollectedInPeriod).toBe('40000'); // 250 + 150 = 400.00 TRY
    expect(branchRow?.activeFileCount).toBe(1);
  });

  it('computes independent totals for a different branch', async () => {
    const rowsB = await reports.getFinancialSummary(dateFrom, dateTo, branchB.id);
    const branchRow = rowsB.find((r) => r.branchId === branchB.id);
    expect(branchRow?.totalOverdue).toBe('20000'); // 200.00 TRY
    expect(branchRow?.totalCollectedInPeriod).toBe('50000'); // 500.00 TRY
  });
});

describe('reports.repository — getCollectionReport', () => {
  it('groups by branch, staff, method and an overall total via GROUPING SETS', async () => {
    const rows = await reports.getCollectionReport(dateFrom, dateTo, 'DAY', { branchId: branchA.id });

    const total = rows.find((r) => r.dimension === 'TOTAL');
    expect(total?.totalAmount).toBe('40000'); // 400.00 TRY

    const branchRow = rows.find((r) => r.dimension === 'BRANCH' && r.branchId === branchA.id);
    expect(branchRow?.totalAmount).toBe('40000');

    const staffRow = rows.find((r) => r.dimension === 'STAFF' && r.staffId === userA.id);
    expect(staffRow?.totalAmount).toBe('40000');

    const cashRow = rows.find((r) => r.dimension === 'METHOD' && r.method === 'CASH');
    const transferRow = rows.find((r) => r.dimension === 'METHOD' && r.method === 'TRANSFER');
    expect(cashRow?.totalAmount).toBe('25000');
    expect(transferRow?.totalAmount).toBe('15000');
  });

  it('filters by method and returns only that method’s dimension rows for the requested branch', async () => {
    const rows = await reports.getCollectionReport(dateFrom, dateTo, 'DAY', { branchId: branchA.id, method: 'CASH' });
    const total = rows.find((r) => r.dimension === 'TOTAL');
    expect(total?.totalAmount).toBe('25000');
    expect(rows.some((r) => r.dimension === 'METHOD' && r.method === 'TRANSFER')).toBe(false);
  });
});

describe('reports.repository — getAgingReport / getAgingDrillThrough', () => {
  it('buckets overdue installments per branch and includes a branch subtotal row', async () => {
    const rows = await reports.getAgingReport(asOf, branchA.id);

    const early = rows.find((r) => r.bucket === 'EARLY');
    const serious = rows.find((r) => r.bucket === 'SERIOUS');
    const subtotal = rows.find((r) => r.bucket === null);

    expect(early?.totalOverdueAmount).toBe('30000'); // 300.00 TRY
    expect(serious?.totalOverdueAmount).toBe('50000'); // 700 - 200 = 500.00 TRY
    expect(subtotal?.totalOverdueAmount).toBe('80000'); // 300 + 500
    expect(subtotal?.installmentCount).toBe(2);
  });

  it('buckets a different branch into CRITICAL independently', async () => {
    const rows = await reports.getAgingReport(asOf, branchB.id);
    const critical = rows.find((r) => r.bucket === 'CRITICAL');
    expect(critical?.totalOverdueAmount).toBe('20000'); // 200.00 TRY
  });

  it('drills through a bucket to the exact installment behind it', async () => {
    const { items: rows, total, page, pageSize } = await reports.getAgingDrillThrough(asOf, 'EARLY', branchA.id, { page: 1, pageSize: 20 });
    expect(rows).toHaveLength(1);
    expect(total).toBe(1);
    expect({ page, pageSize }).toEqual({ page: 1, pageSize: 20 });
    expect(rows[0]?.installmentId).toBe(installmentA2Id);
    expect(rows[0]?.customerName).toBe('Customer A');
    expect(rows[0]?.overdueAmount).toBe('30000');
    expect(rows[0]?.daysOverdue).toBe(5);
  });

  it('measures overdue days from the injected asOf day, not the database clock', async () => {
    const nextDay = new Date(asOf.getTime() + 86_400_000);
    const { items } = await reports.getAgingDrillThrough(nextDay, 'EARLY', branchA.id, { page: 1, pageSize: 20 });
    expect(items.find((r) => r.installmentId === installmentA2Id)?.daysOverdue).toBe(6);
  });

  it('paginates the drill-through: stable order across pages even with tied due dates, real total past the end', async () => {
    // Own branch, so the other suites' per-branch totals are untouched.
    const branchC = await prisma.branch.create({ data: { code: `${FIXTURE_TAG}-C`, name: `${FIXTURE_TAG} Branch C` } });
    const customerC = await prisma.customer.create({
      data: { customerNo: `${FIXTURE_TAG}-CC`, type: 'INDIVIDUAL', fullName: 'Customer C', phone: uniqueTestPhone(), branchId: branchC.id },
    });
    const fileC = await prisma.receivableFile.create({
      data: {
        fileNo: `${FIXTURE_TAG}-FC`, customerId: customerC.id, branchId: branchC.id,
        type: 'TEDAVI', currency: 'TRY', totalAmount: '500.00', status: 'ACTIVE',
      },
    });
    const planC = await prisma.installmentPlan.create({
      data: { fileId: fileC.id, version: 1, planType: 'EQUAL', intervalType: 'MONTHLY', installmentCount: 5, status: 'ACTIVE', activatedAt: today },
    });
    try {
      // Five EARLY installments: two 6 days overdue, three tied at 3 days.
      const dueDays = [6, 6, 3, 3, 3];
      const created = [];
      for (const [i, d] of dueDays.entries()) {
        created.push(await prisma.installment.create({
          data: { planId: planC.id, seq: i + 1, dueDate: daysAgo(d), amount: '100.00', paidAmount: '0.00', status: 'OVERDUE' },
        }));
      }

      const pages = [];
      for (const pageNo of [1, 2, 3]) {
        pages.push(await reports.getAgingDrillThrough(asOf, 'EARLY', branchC.id, { page: pageNo, pageSize: 2 }));
      }
      expect(pages.map((p) => p.items.length)).toEqual([2, 2, 1]);
      expect(pages.every((p) => p.total === 5)).toBe(true);

      const seen = pages.flatMap((p) => p.items.map((r) => r.installmentId));
      expect(new Set(seen).size).toBe(5); // nothing repeated or skipped across page boundaries
      expect(new Set(seen)).toEqual(new Set(created.map((c) => c.id)));
      const days = pages.flatMap((p) => p.items.map((r) => r.daysOverdue));
      expect(days).toEqual([...days].sort((a, b) => b - a)); // most overdue first

      const pastEnd = await reports.getAgingDrillThrough(asOf, 'EARLY', branchC.id, { page: 4, pageSize: 2 });
      expect(pastEnd.items).toHaveLength(0);
      expect(pastEnd.total).toBe(5);
    } finally {
      await prisma.installment.deleteMany({ where: { planId: planC.id } });
      await prisma.installmentPlan.deleteMany({ where: { id: planC.id } });
      await prisma.receivableFile.deleteMany({ where: { id: fileC.id } });
      await prisma.customer.deleteMany({ where: { id: customerC.id } });
      await prisma.branch.deleteMany({ where: { id: branchC.id } });
    }
  });
});

describe('reports.repository — getCashFlowProjection', () => {
  it('places already-overdue and near-term amounts in the 0-30 bucket for branch A', async () => {
    const rows = await reports.getCashFlowProjection(asOf, branchA.id);
    const branchRow = rows.find((r) => r.branchId === branchA.id);
    // 300 (overdue) + 500 (overdue remaining) + 400 (due in 20d) = 1200.00 TRY
    expect(branchRow?.due0To30).toBe('120000');
    expect(branchRow?.due31To60).toBe('0');
  });

  it('places a 45-day-out amount in the 31-60 bucket for branch B', async () => {
    const rows = await reports.getCashFlowProjection(asOf, branchB.id);
    const branchRow = rows.find((r) => r.branchId === branchB.id);
    expect(branchRow?.due0To30).toBe('20000'); // the 65-day-overdue 200.00
    expect(branchRow?.due31To60).toBe('60000'); // the 45-day-out 600.00
  });
});

describe('reports.repository — getStaffPerformance', () => {
  it('computes collected/due independently per staff member', async () => {
    const rows = await reports.getStaffPerformance(dateFrom, dateTo, branchA.id);
    const rowA = rows.find((r) => r.staffId === userA.id);
    expect(rowA?.dueAmount).toBe('240000'); // 1000+300+700+400 = 2400.00 TRY
    expect(rowA?.collectedAmount).toBe('40000'); // 400.00 TRY
    expect(rowA?.kpi).toBeCloseTo(400 / 2400, 10);
  });

  it('gives a clean round KPI for staff B (500/800 = 0.625)', async () => {
    const rows = await reports.getStaffPerformance(dateFrom, dateTo, branchB.id);
    const rowB = rows.find((r) => r.staffId === userB.id);
    expect(rowB?.dueAmount).toBe('80000'); // 200+600 = 800.00 TRY
    expect(rowB?.collectedAmount).toBe('50000'); // 500.00 TRY
    expect(rowB?.kpi).toBe(0.625);
  });
});

describe('reports.repository — getDashboardKpis', () => {
  it('scopes every indicator to branch A only', async () => {
    const { combined: kpis } = await reports.getDashboardKpis(asOf, dateFrom, dateTo, { branchId: branchA.id });
    expect(kpis.totalFileCount).toBe(1);
    expect(kpis.activeFileCount).toBe(1);
    expect(kpis.overdueFileCount).toBe(1);
    expect(kpis.totalOutstandingBalance).toBe(120000n); // (1000-1000)+(300-0)+(700-200)+(400-0) = 1200.00 TRY
    expect(kpis.totalOverdueAmount).toBe(80000n);
    expect(kpis.totalCollectedInPeriod).toBe(40000n);
    expect(kpis.totalCollectedToday).toBe(0n); // fixture collections are backdated, never "today"
  });

  it('scopes every indicator to branch B independently', async () => {
    const { combined: kpis } = await reports.getDashboardKpis(asOf, dateFrom, dateTo, { branchId: branchB.id });
    expect(kpis.totalFileCount).toBe(1);
    expect(kpis.overdueFileCount).toBe(1);
    expect(kpis.totalOutstandingBalance).toBe(80000n); // (200-0)+(600-0) = 800.00 TRY
    expect(kpis.totalOverdueAmount).toBe(20000n);
    expect(kpis.totalCollectedInPeriod).toBe(50000n);
  });

  it('filters by staffId down to that one file', async () => {
    const { combined: kpis } = await reports.getDashboardKpis(asOf, dateFrom, dateTo, { branchId: branchA.id, staffId: userA.id });
    expect(kpis.totalFileCount).toBe(1);
    const { combined: noneForOtherStaff } = await reports.getDashboardKpis(asOf, dateFrom, dateTo, { branchId: branchA.id, staffId: userB.id });
    expect(noneForOtherStaff.totalFileCount).toBe(0);
  });
});
