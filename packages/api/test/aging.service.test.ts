import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { LocalDate } from '@alacak-takip/domain';
import type { InstallmentStatus, PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { uniqueTestPhone } from './support/identity.js';

// §12.2's nightly jobs against live Postgres, with a chunk size of 2 so a
// handful of fixture rows crosses several chunk boundaries. Both jobs scan
// the whole table, so every assertion looks only at this file's own rows —
// never at the jobs' global counts.
const envPath = fileURLToPath(new URL('../.env', import.meta.url));
const match = /^DATABASE_URL="?(.*?)"?$/m.exec(readFileSync(envPath, 'utf-8'));
if (!match?.[1]) {
  throw new Error('aging.service.test.ts requires a real DATABASE_URL in packages/api/.env to run against');
}
process.env['DATABASE_URL'] = process.env['TEST_DATABASE_URL'] ?? match[1]; // TEST_DATABASE_URL: run against a separate test database

const TAG = `AGE-${Date.now()}`;
const CHUNK = 2;

let prisma: PrismaClient;
let aging: typeof import('../src/services/aging.service.js');
let today: LocalDate;
const now = new Date();

let branchId: string;
let userId: string;
let customerId: string;
const fileIds: string[] = [];
// Part C fixtures: extra branches / users / customers, removed in afterAll.
const extraBranchIds: string[] = [];
const extraUserIds: string[] = [];
const extraCustomerIds: string[] = [];

// A calendar day `offset` days from `today`, as stored in Installment.dueDate (@db.Date).
const day = (offset: number): Date => new Date(Date.UTC(today.year, today.month - 1, today.day + offset));

const makeFile = async (
  name: string,
  installments: { offset: number; amount: string; paid: string; status: InstallmentStatus }[],
  assigned = true,
  where: { branchId: string; customerId: string } = { branchId, customerId },
): Promise<{ fileId: string; ids: string[] }> => {
  const file = await prisma.receivableFile.create({
    data: {
      fileNo: `${TAG}-${name}`, customerId: where.customerId, branchId: where.branchId, ...(assigned ? { assignedUserId: userId } : {}),
      type: 'TEDAVI', currency: 'TRY', totalAmount: '1000.00', status: 'ACTIVE',
    },
  });
  fileIds.push(file.id);
  const plan = await prisma.installmentPlan.create({
    data: { fileId: file.id, version: 1, planType: 'EQUAL', intervalType: 'MONTHLY', installmentCount: installments.length, status: 'ACTIVE', activatedAt: now },
  });
  const ids: string[] = [];
  for (const [i, inst] of installments.entries()) {
    const row = await prisma.installment.create({
      data: { planId: plan.id, seq: i + 1, dueDate: day(inst.offset), amount: inst.amount, paidAmount: inst.paid, status: inst.status },
    });
    ids.push(row.id);
  }
  return { fileId: file.id, ids };
};

const statuses = async (ids: string[]): Promise<InstallmentStatus[]> => {
  const rows = await prisma.installment.findMany({ where: { id: { in: ids } }, select: { id: true, status: true } });
  return ids.map((id) => rows.find((r) => r.id === id)?.status as InstallmentStatus);
};

beforeAll(async () => {
  ({ prisma } = await import('../src/db.js'));
  aging = await import('../src/services/aging.service.js');
  const { toLocalDate } = await import('../src/services/localDate.util.js');
  today = toLocalDate(now);

  branchId = (await prisma.branch.create({ data: { code: `${TAG}-B`, name: `${TAG} Branch` } })).id;
  userId = (await prisma.user.create({
    data: { email: `${TAG.toLowerCase()}@example.com`, passwordHash: 'x', fullName: `${TAG} Agent`, role: 'COLLECTION_AGENT', branchId },
  })).id;
  customerId = (await prisma.customer.create({
    data: { customerNo: `${TAG}-C`, type: 'INDIVIDUAL', fullName: `${TAG} Customer`, phone: uniqueTestPhone(), branchId, assignedUserId: userId },
  })).id;
}, 30_000);

afterAll(async () => {
  await prisma.collectionTask.deleteMany({ where: { fileId: { in: fileIds } } });
  await prisma.installment.deleteMany({ where: { plan: { fileId: { in: fileIds } } } });
  await prisma.installmentPlan.deleteMany({ where: { fileId: { in: fileIds } } });
  await prisma.receivableFile.deleteMany({ where: { id: { in: fileIds } } });
  await prisma.customer.deleteMany({ where: { id: { in: [customerId, ...extraCustomerIds] } } });
  await prisma.user.deleteMany({ where: { id: { in: [userId, ...extraUserIds] } } });
  await prisma.branch.deleteMany({ where: { id: { in: [branchId, ...extraBranchIds] } } });
  await prisma.$disconnect();
}, 30_000);

describe('dailyStatusSweep (chunked)', () => {
  it('rolls every candidate across chunk boundaries, leaves the rest alone, and is idempotent on rerun', async () => {
    const { ids } = await makeFile('SWEEP', [
      { offset: -1, amount: '100.00', paid: '0.00', status: 'PENDING' }, // -> OVERDUE
      { offset: 0, amount: '100.00', paid: '0.00', status: 'PENDING' }, // -> DUE_TODAY
      { offset: -2, amount: '100.00', paid: '0.00', status: 'DUE_TODAY' }, // -> OVERDUE
      { offset: -3, amount: '100.00', paid: '40.00', status: 'PARTIAL' }, // -> PARTIAL_OVERDUE
      { offset: 10, amount: '100.00', paid: '0.00', status: 'PENDING' }, // unchanged
      { offset: 5, amount: '100.00', paid: '30.00', status: 'PARTIAL' }, // unchanged
      { offset: -9, amount: '100.00', paid: '0.00', status: 'OVERDUE' }, // not a candidate
    ]);

    const first = await aging.dailyStatusSweep(today, now, CHUNK);
    expect(first.installmentsUpdated).toBeGreaterThanOrEqual(4);
    expect(await statuses(ids)).toEqual(['OVERDUE', 'DUE_TODAY', 'OVERDUE', 'PARTIAL_OVERDUE', 'PENDING', 'PARTIAL', 'OVERDUE']);

    await aging.dailyStatusSweep(today, now, CHUNK);
    expect(await statuses(ids)).toEqual(['OVERDUE', 'DUE_TODAY', 'OVERDUE', 'PARTIAL_OVERDUE', 'PENDING', 'PARTIAL', 'OVERDUE']);
  });

  it('never overwrites a row a posting moved between the chunk read and the write (compare-and-set)', async () => {
    const { ids } = await makeFile('CAS', [
      { offset: -1, amount: '100.00', paid: '0.00', status: 'PENDING' },
      { offset: -1, amount: '100.00', paid: '0.00', status: 'PENDING' },
    ]);
    const [raced, untouched] = ids as [string, string];

    // Simulate a collection posting landing right after the sweep reads the
    // chunk containing `raced`: it is now fully paid. (Patched by hand, not
    // vi.spyOn — Prisma's delegates are proxies that spyOn's restore breaks.)
    const delegate = prisma.installment;
    const realFindMany = delegate.findMany;
    const racingFindMany = async (args: Parameters<typeof realFindMany>[0]) => {
      const rows: { id: string }[] = await realFindMany.call(delegate, args);
      if (rows.some((r) => r.id === raced)) {
        await prisma.installment.update({ where: { id: raced }, data: { paidAmount: '100.00', status: 'PAID' } });
      }
      return rows;
    };
    Object.assign(delegate, { findMany: racingFindMany });
    try {
      await aging.dailyStatusSweep(today, now, CHUNK);
    } finally {
      Object.assign(delegate, { findMany: realFindMany });
    }

    expect(await statuses([raced, untouched])).toEqual(['PAID', 'OVERDUE']);
  });

  it('completes an ACTIVE file whose balance is already zero once one of its installments changes status', async () => {
    // A stale PARTIAL row that is in fact fully paid — the inconsistency this
    // defensive check exists for.
    const { fileId, ids } = await makeFile('SETTLED', [
      { offset: -40, amount: '100.00', paid: '100.00', status: 'PAID' },
      { offset: -1, amount: '100.00', paid: '100.00', status: 'PARTIAL' },
    ]);
    const { fileId: openFileId } = await makeFile('OPEN', [{ offset: -1, amount: '100.00', paid: '0.00', status: 'PENDING' }]);

    await aging.dailyStatusSweep(today, now, CHUNK);

    expect(await statuses(ids)).toEqual(['PAID', 'PAID']);
    const settled = await prisma.receivableFile.findUniqueOrThrow({ where: { id: fileId } });
    expect(settled.status).toBe('COMPLETED');
    expect(settled.closedAt?.getTime()).toBe(now.getTime());
    expect((await prisma.receivableFile.findUniqueOrThrow({ where: { id: openFileId } })).status).toBe('ACTIVE');
  });
});

describe('agingTaskGenerator (chunked, bulk insert)', () => {
  it('creates one task per overdue installment+bucket across chunks, skips unassigned files, and never duplicates on rerun', async () => {
    const { fileId, ids } = await makeFile('TASKS', [
      { offset: -3, amount: '100.00', paid: '0.00', status: 'OVERDUE' }, // EARLY
      { offset: -20, amount: '100.00', paid: '0.00', status: 'OVERDUE' }, // FOLLOW_UP
      { offset: -45, amount: '100.00', paid: '50.00', status: 'PARTIAL_OVERDUE' }, // SERIOUS
      { offset: 10, amount: '100.00', paid: '0.00', status: 'PENDING' }, // not overdue
    ]);
    const { fileId: unassignedFileId } = await makeFile('UNASSIGNED', [{ offset: -3, amount: '100.00', paid: '0.00', status: 'OVERDUE' }], false);

    const first = await aging.agingTaskGenerator(today, now, undefined, CHUNK);
    expect(first.tasksCreated).toBeGreaterThanOrEqual(3);
    expect(first.skippedUnassigned).toBeGreaterThanOrEqual(1);

    const tasks = await prisma.collectionTask.findMany({ where: { fileId }, orderBy: { sourceKey: 'asc' } });
    expect(tasks).toHaveLength(3);
    expect(new Set(tasks.map((t) => t.sourceKey))).toEqual(new Set(ids.slice(0, 3).map((id, i) => `OVERDUE:${id}:${['EARLY', 'FOLLOW_UP', 'SERIOUS'][i]}`)));
    expect(tasks.every((t) => t.ownerId === userId && t.autoCreated && t.type === 'OVERDUE_CALL')).toBe(true);
    expect(tasks.every((t) => t.dueDate.getTime() === day(0).getTime())).toBe(true);
    expect(await prisma.collectionTask.count({ where: { fileId: unassignedFileId } })).toBe(0);

    await aging.agingTaskGenerator(today, now, undefined, CHUNK);
    expect(await prisma.collectionTask.count({ where: { fileId } })).toBe(3);
  });
});

// §21 "Gecikme oluştuğunda sistem otomatik görev oluşturmalıdır" — also for a
// file with no Sorumlu Personel (client 2026-11-02): the task goes to the
// branch's active branch manager (several → first by full name); no manager
// → skipped and logged with the file id. Never a second open task for the
// same installment, never a duplicate on rerun.
describe('agingTaskGenerator — unassigned files (Part C)', () => {
  const newBranch = async (code: string): Promise<{ branchId: string; customerId: string }> => {
    const b = (await prisma.branch.create({ data: { code: `${TAG}-${code}`, name: `${TAG} ${code}` } })).id;
    extraBranchIds.push(b);
    const c = (await prisma.customer.create({
      data: { customerNo: `${TAG}-C-${code}`, type: 'INDIVIDUAL', fullName: `${TAG} Customer ${code}`, phone: uniqueTestPhone(), branchId: b },
    })).id;
    extraCustomerIds.push(c);
    return { branchId: b, customerId: c };
  };
  const newManager = async (b: string, fullName: string, isActive = true): Promise<string> => {
    const id = (await prisma.user.create({
      data: { email: `${TAG.toLowerCase()}-${fullName.replace(/\W/g, '').toLowerCase()}-${b.slice(0, 6)}@example.com`, passwordHash: 'x', fullName, role: 'BRANCH_MANAGER', branchId: b, isActive },
    })).id;
    extraUserIds.push(id);
    return id;
  };

  it('an unassigned overdue file → the task goes to the active branch manager, first by full name; no duplicate on rerun', async () => {
    const where = await newBranch('MGR');
    await newManager(where.branchId, `${TAG} Zeynep Yılmaz`);
    const ahmet = await newManager(where.branchId, `${TAG} Ahmet Kaya`);
    await newManager(where.branchId, `${TAG} Aaa Pasif`, false); // inactive: never chosen
    const { fileId, ids } = await makeFile('UNASSIGNED-MGR', [{ offset: -3, amount: '100.00', paid: '0.00', status: 'OVERDUE' }], false, where);

    const first = await aging.agingTaskGenerator(today, now, undefined, CHUNK);
    expect(first.tasksForBranchManager).toBeGreaterThanOrEqual(1);
    const tasks = await prisma.collectionTask.findMany({ where: { fileId } });
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ ownerId: ahmet, autoCreated: true, type: 'OVERDUE_CALL', sourceKey: `OVERDUE:${ids[0]}:EARLY` });

    await aging.agingTaskGenerator(today, now, undefined, CHUNK);
    expect(await prisma.collectionTask.count({ where: { fileId } })).toBe(1);
  });

  it('keeps "no new automatic task while the installment has an open one" for the manager’s task', async () => {
    const where = await newBranch('OPEN');
    await newManager(where.branchId, `${TAG} Mehmet Demir`);
    const { fileId } = await makeFile('UNASSIGNED-OPEN', [{ offset: -3, amount: '100.00', paid: '0.00', status: 'OVERDUE' }], false, where);
    await aging.agingTaskGenerator(today, now, undefined, CHUNK);
    expect(await prisma.collectionTask.count({ where: { fileId } })).toBe(1);

    // The installment moves on to the next class while its task is open:
    // nothing new (the task is still OPEN).
    await prisma.installment.updateMany({ where: { plan: { fileId } }, data: { dueDate: day(-20) } });
    const second = await aging.agingTaskGenerator(today, now, undefined, CHUNK);
    expect(second.skippedOpenTask).toBeGreaterThanOrEqual(1);
    expect(await prisma.collectionTask.count({ where: { fileId } })).toBe(1);
  });

  it('no active branch manager either → skipped, counted and logged with the file id', async () => {
    const { logger } = await import('../src/observability/logger.js');
    const warn = vi.spyOn(logger, 'warn');
    try {
      const where = await newBranch('NONE');
      await newManager(where.branchId, `${TAG} Pasif Müdür`, false);
      const { fileId } = await makeFile('UNASSIGNED-NONE', [{ offset: -3, amount: '100.00', paid: '0.00', status: 'OVERDUE' }], false, where);

      const result = await aging.agingTaskGenerator(today, now, undefined, CHUNK);
      expect(result.skippedUnassigned).toBeGreaterThanOrEqual(1);
      expect(await prisma.collectionTask.count({ where: { fileId } })).toBe(0);
      const logged = warn.mock.calls.filter(([data]) => (data as { fileId?: string }).fileId === fileId);
      expect(logged).toHaveLength(1);
      expect(logged[0]?.[1]).toBe('aging task skipped: file has no assignee and its branch no active manager');
    } finally {
      warn.mockRestore();
    }
  });
});
