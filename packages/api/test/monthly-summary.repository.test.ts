import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { uniqueTestPhone } from './support/identity.js';

// Vadeye Göre Aylık Özet against real Postgres (raw SQL with GROUPING SETS
// — see reports.repository.test.ts for why this can't be mocked). The
// client's five columns: Toplam Borçlandırma (files sold that month),
// Alınması Gereken (installments due), Alınan (paid of those), Alınamayan
// (the difference), Aktif Dosya (files with an installment due). Fixed
// dates in 2024–2025, so every figure is exact whenever the suite runs;
// everything is scoped to this suite's own branch.
const envPath = fileURLToPath(new URL('../.env', import.meta.url));
const match = /^DATABASE_URL="?(.*?)"?$/m.exec(readFileSync(envPath, 'utf-8'));
if (!match?.[1]) throw new Error('monthly-summary.repository.test.ts requires DATABASE_URL in packages/api/.env');
process.env['DATABASE_URL'] = process.env['TEST_DATABASE_URL'] ?? match[1];

let prisma: PrismaClient;
let reports: typeof import('../src/repositories/sql/reports.repository.js');

const TAG = `MSUM-${Date.now()}`;
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const START = day('2025-01-01');
const END = day('2025-03-31');

let branch: { id: string };
let userX: { id: string };
let userY: { id: string };
let customer: { id: string };
let fileX: { id: string };
let fileY: { id: string };
const fileIds: string[] = [];

type FileStatus = 'DRAFT' | 'ACTIVE' | 'COMPLETED' | 'WRITTEN_OFF' | 'CANCELLED';

beforeAll(async () => {
  ({ prisma } = await import('../src/db.js'));
  reports = await import('../src/repositories/sql/reports.repository.js');

  branch = await prisma.branch.create({ data: { code: TAG, name: `${TAG} Branch` } });
  userX = await prisma.user.create({ data: { email: `${TAG.toLowerCase()}-x@example.com`, passwordHash: 'x', fullName: 'Staff X', role: 'COLLECTION_AGENT', branchId: branch.id } });
  userY = await prisma.user.create({ data: { email: `${TAG.toLowerCase()}-y@example.com`, passwordHash: 'x', fullName: 'Staff Y', role: 'COLLECTION_AGENT', branchId: branch.id } });
  customer = await prisma.customer.create({
    data: { customerNo: `${TAG}-C`, type: 'INDIVIDUAL', fullName: 'Hasta Örnek', phone: uniqueTestPhone(), branchId: branch.id, assignedUserId: userX.id },
  });
  const file = async (suffix: string, assignedUserId: string, totalAmount: string, status: FileStatus = 'ACTIVE', openedAt?: Date) => {
    const f = await prisma.receivableFile.create({
      data: {
        fileNo: `${TAG}-${suffix}`, customerId: customer.id, branchId: branch.id, assignedUserId, type: 'TEDAVI', currency: 'TRY', totalAmount, status,
        ...(openedAt ? { openedAt } : {}),
      },
    });
    fileIds.push(f.id);
    return f;
  };
  const plan = (fileId: string, status: 'ACTIVE' | 'CANCELLED', activatedAt: Date | null, version = 1) =>
    prisma.installmentPlan.create({ data: { fileId, version, planType: 'CUSTOM', intervalType: 'CUSTOM', installmentCount: 1, status, activatedAt } });

  // Sold in January (activated 5 Jan) — 10.000 ₺.
  fileX = await file('FX', userX.id, '10000.00');
  const planX = await plan(fileX.id, 'ACTIVE', new Date('2025-01-05T10:00:00Z'));
  const cancelledPlanX = await plan(fileX.id, 'CANCELLED', null, 2);
  // Activated 31 Jan 22:30 UTC = 1 Feb 01:30 in İstanbul: sold in FEBRUARY.
  fileY = await file('FY', userY.id, '10000.00');
  const planY = await plan(fileY.id, 'ACTIVE', new Date('2025-01-31T22:30:00Z'));
  // March: a written-off file still counts as sold; a file with no activation
  // time falls back to openedAt (15 Mar).
  const writtenOff = await file('FW', userX.id, '2000.00', 'WRITTEN_OFF');
  await plan(writtenOff.id, 'ACTIVE', new Date('2025-03-02T09:00:00Z'));
  await file('FO', userX.id, '3000.00', 'ACTIVE', new Date('2025-03-15T08:00:00Z'));
  // Never counted: a draft (not sold) and a cancelled file (sale reversed).
  await file('FD', userX.id, '50000.00', 'DRAFT', new Date('2025-01-10T08:00:00Z'));
  const cancelled = await file('FC', userX.id, '70000.00', 'CANCELLED');
  await plan(cancelled.id, 'CANCELLED', new Date('2025-01-12T08:00:00Z'));
  // The client's September example: 1.000.000 ₺ sold.
  const sept = await file('FS', userX.id, '1000000.00');
  await plan(sept.id, 'ACTIVE', new Date('2025-09-10T09:00:00Z'));

  const inst = (planId: string, seq: number, due: string, amount: string, paidAmount: string, status: 'PAID' | 'PARTIAL_OVERDUE' | 'OVERDUE' | 'PENDING' | 'CANCELLED') =>
    prisma.installment.create({ data: { planId, seq, dueDate: day(due), amount, paidAmount, status } });

  // January: 1000 paid, 500 with 200 paid (the 200 came in February — it
  // still counts for January), Y's 100 unpaid.
  await inst(planX.id, 1, '2025-01-10', '1000.00', '1000.00', 'PAID');
  await inst(planX.id, 2, '2025-01-31', '500.00', '200.00', 'PARTIAL_OVERDUE');
  await inst(planY.id, 1, '2025-01-15', '100.00', '0.00', 'OVERDUE');
  // February: nothing paid yet.
  await inst(planX.id, 3, '2025-02-10', '800.00', '0.00', 'OVERDUE');
  await inst(planX.id, 4, '2025-02-20', '700.00', '0.00', 'PENDING');
  // Excluded: a cancelled installment, and an installment of a cancelled plan.
  await inst(planX.id, 5, '2025-02-05', '999.00', '0.00', 'CANCELLED');
  await inst(cancelledPlanX.id, 1, '2025-02-12', '5000.00', '0.00', 'OVERDUE');
  // September example: 100.000 ₺ due, 80.000 ₺ paid.
  await inst(planX.id, 8, '2025-09-05', '60000.00', '60000.00', 'PAID');
  await inst(planX.id, 9, '2025-09-25', '40000.00', '20000.00', 'PARTIAL_OVERDUE');
  // Outside the range on both sides.
  await inst(planX.id, 6, '2024-12-31', '111.00', '0.00', 'OVERDUE');
  await inst(planX.id, 7, '2025-04-01', '222.00', '0.00', 'PENDING');

  // Cash movements, including cancelled and advance-funded ones: the report
  // reads none of them (only installments and files).
  const advance = await prisma.customerAdvance.create({ data: { customerId: customer.id, amount: '400.00', usedAmount: '400.00', currency: 'TRY' } });
  const col = (n: number, fileId: string, paid: string, amount: string, extra: Record<string, unknown> = {}) =>
    prisma.collection.create({
      data: { receiptNo: `${TAG}-C${n}`, fileId, customerId: customer.id, amount, currency: 'TRY', paidAt: day(paid), method: 'CASH', createdById: userX.id, ...extra },
    });
  await col(1, fileX.id, '2025-01-10', '1000.00');
  await col(2, fileX.id, '2025-02-01', '200.00');
  await col(3, fileX.id, '2025-02-03', '300.00', { cancelledAt: new Date() });
  await col(4, fileX.id, '2025-02-04', '400.00', { fundedByAdvanceId: advance.id });
}, 30_000);

afterAll(async () => {
  await prisma.collection.deleteMany({ where: { fileId: { in: fileIds } } });
  await prisma.customerAdvance.deleteMany({ where: { customerId: customer.id } });
  await prisma.installment.deleteMany({ where: { plan: { fileId: { in: fileIds } } } });
  await prisma.installmentPlan.deleteMany({ where: { fileId: { in: fileIds } } });
  await prisma.receivableFile.deleteMany({ where: { id: { in: fileIds } } });
  await prisma.customer.delete({ where: { id: customer.id } });
  await prisma.user.deleteMany({ where: { id: { in: [userX.id, userY.id] } } });
  await prisma.branch.delete({ where: { id: branch.id } });
  await prisma.$disconnect();
}, 30_000);

const zero = { newDebtAmount: '0', expectedAmount: '0', collectedAmount: '0', uncollectedAmount: '0', activeFileCount: 0 };

describe('getMonthlySummary', () => {
  it('the five columns per month, every month present, total last', async () => {
    const rows = await reports.getMonthlySummary(START, END, { branchId: branch.id });
    expect(rows).toEqual([
      // Sold: X (10.000). Due: X's 1000 + 500 and Y's 100, across 2 files.
      { month: '2025-01', newDebtAmount: '1000000', expectedAmount: '160000', collectedAmount: '120000', uncollectedAmount: '40000', activeFileCount: 2 },
      // Sold: Y (activated 01:30 İstanbul on 1 Feb). Due: X's 800 + 700.
      { month: '2025-02', newDebtAmount: '1000000', expectedAmount: '150000', collectedAmount: '0', uncollectedAmount: '150000', activeFileCount: 1 },
      // Sold: written-off 2.000 + openedAt-fallback 3.000. Nothing due.
      { month: '2025-03', ...zero, newDebtAmount: '500000' },
      // Aktif Dosya on the total: X and Y once each, not 2 + 1.
      { month: null, newDebtAmount: '2500000', expectedAmount: '310000', collectedAmount: '120000', uncollectedAmount: '190000', activeFileCount: 2 },
    ]);
  });

  it('the client’s own sketch: Eylül — 1.000.000 sold, 100.000 due, 80.000 in, 20.000 not', async () => {
    const rows = await reports.getMonthlySummary(day('2025-09-01'), day('2025-09-30'), { branchId: branch.id });
    expect(rows[0]).toEqual({
      month: '2025-09',
      newDebtAmount: '100000000',
      expectedAmount: '10000000',
      collectedAmount: '8000000',
      uncollectedAmount: '2000000',
      activeFileCount: 1,
    });
  });

  it('alınması gereken = alınan + alınamayan on every row', async () => {
    const rows = await reports.getMonthlySummary(day('2024-12-01'), day('2025-12-31'), { branchId: branch.id });
    for (const r of rows) expect(BigInt(r.expectedAmount)).toBe(BigInt(r.collectedAmount) + BigInt(r.uncollectedAmount));
  });

  it('a staff filter is that person’s portfolio, in both cohorts', async () => {
    const rows = await reports.getMonthlySummary(START, day('2025-02-28'), { branchId: branch.id, staffId: userY.id });
    expect(rows).toEqual([
      { month: '2025-01', ...zero, expectedAmount: '10000', uncollectedAmount: '10000', activeFileCount: 1 },
      { month: '2025-02', ...zero, newDebtAmount: '1000000' },
      { month: null, newDebtAmount: '1000000', expectedAmount: '10000', collectedAmount: '0', uncollectedAmount: '10000', activeFileCount: 1 },
    ]);
  });

  it('a quiet month still appears, with zeros, and so does the total', async () => {
    const rows = await reports.getMonthlySummary(day('2025-05-01'), day('2025-05-31'), { branchId: branch.id });
    expect(rows).toEqual([
      { month: '2025-05', ...zero },
      { month: null, ...zero },
    ]);
  });

  it('a year boundary groups December and January apart', async () => {
    const rows = await reports.getMonthlySummary(day('2024-12-01'), day('2025-01-31'), { branchId: branch.id });
    expect(rows.map((r) => [r.month, r.newDebtAmount, r.expectedAmount, r.activeFileCount])).toEqual([
      ['2024-12', '0', '11100', 1],
      ['2025-01', '1000000', '160000', 2],
      [null, '1000000', '171100', 2],
    ]);
  });
});
