import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { Prisma, type PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { uniqueTestPhone } from './support/identity.js';

// The DEBT backfill migration (20260928170000_backfill_debt_ledger), run
// against files shaped like pre-fix data: live files with ledger activity
// but no DEBT line. Executes the migration's own SQL file — the same bytes
// `prisma migrate deploy` ran — twice.
const envPath = fileURLToPath(new URL('../.env', import.meta.url));
const match = /^DATABASE_URL="?(.*?)"?$/m.exec(readFileSync(envPath, 'utf-8'));
if (!match?.[1]) throw new Error('debt-backfill.test.ts requires DATABASE_URL in packages/api/.env');
process.env['DATABASE_URL'] = process.env['TEST_DATABASE_URL'] ?? match[1]; // TEST_DATABASE_URL: run against a separate test database

const MIGRATION_SQL = readFileSync(
  fileURLToPath(new URL('../prisma/migrations/20260928170000_backfill_debt_ledger/migration.sql', import.meta.url)),
  'utf-8',
);

const TAG = `DEBTBF-${Date.now()}`;
let prisma: PrismaClient;
let branch: { id: string };
let customer: { id: string };
const fileIds: string[] = [];

const file = async (status: 'DRAFT' | 'ACTIVE' | 'COMPLETED' | 'WRITTEN_OFF' | 'CANCELLED', total: string, activatedAt: Date | null) => {
  const f = await prisma.receivableFile.create({
    data: {
      fileNo: `${TAG}-${status}-${fileIds.length}`,
      customerId: customer.id,
      branchId: branch.id,
      type: 'TEDAVI',
      currency: 'TRY',
      totalAmount: total,
      status,
      openedAt: new Date(Date.UTC(2026, 5, 1)),
    },
  });
  fileIds.push(f.id);
  if (activatedAt) {
    await prisma.installmentPlan.create({
      data: { fileId: f.id, version: 1, planType: 'EQUAL', intervalType: 'MONTHLY', installmentCount: 1, status: status === 'DRAFT' ? 'DRAFT' : 'ACTIVE', activatedAt },
    });
  }
  return f;
};

const collectionLine = (fileId: string, credit: string, at: Date) =>
  prisma.ledgerEntry.create({
    data: {
      customerId: customer.id, fileId, entryDate: at, entryType: 'COLLECTION', credit, currency: 'TRY',
      description: `${TAG} payment`, sourceType: 'Test', sourceId: fileId, createdAt: at,
    },
  });

const ledgerOf = (fileId: string) =>
  prisma.ledgerEntry.findMany({ where: { fileId }, orderBy: [{ entryDate: 'asc' }, { createdAt: 'asc' }] });

beforeAll(async () => {
  ({ prisma } = await import('../src/db.js'));
  branch = await prisma.branch.create({ data: { code: `${TAG}-B`, name: `${TAG} Branch` } });
  customer = await prisma.customer.create({
    data: { customerNo: `${TAG}-C`, type: 'INDIVIDUAL', fullName: `${TAG} Customer`, phone: uniqueTestPhone(), branchId: branch.id },
  });
});

afterAll(async () => {
  await prisma.ledgerEntry.deleteMany({ where: { fileId: { in: fileIds } } });
  await prisma.installmentPlan.deleteMany({ where: { fileId: { in: fileIds } } });
  await prisma.receivableFile.deleteMany({ where: { id: { in: fileIds } } });
  await prisma.customer.delete({ where: { id: customer.id } });
  await prisma.branch.delete({ where: { id: branch.id } });
  // audit_logs rows stay: append-only by design (INV-9), like every suite's.
  await prisma.$disconnect();
});

describe('DEBT backfill migration', () => {
  it('gives every live file without one exactly one DEBT line, dated to activation and ordered first; leaves DRAFT/CANCELLED alone; safe to re-run', async () => {
    const activated = new Date(Date.UTC(2026, 6, 10, 9, 0, 0));
    const paid = new Date(activated.getTime()); // a payment booked in the very same instant as activation
    const active = await file('ACTIVE', '1000.00', activated);
    await collectionLine(active.id, '400.00', paid);
    const completed = await file('COMPLETED', '500.00', activated);
    await collectionLine(completed.id, '500.00', new Date(activated.getTime() + 86_400_000));
    const writtenOff = await file('WRITTEN_OFF', '300.00', activated);
    const noPlanDate = await file('ACTIVE', '200.00', null); // no activatedAt → openedAt
    const draft = await file('DRAFT', '900.00', null);
    const cancelled = await file('CANCELLED', '800.00', null);

    await prisma.$executeRawUnsafe(MIGRATION_SQL);
    await prisma.$executeRawUnsafe(MIGRATION_SQL); // idempotent

    const debtOf = async (id: string) => (await ledgerOf(id)).filter((e) => e.entryType === 'DEBT');
    for (const [f, amount] of [[active, '1000'], [completed, '500'], [writtenOff, '300'], [noPlanDate, '200']] as const) {
      const debts = await debtOf(f.id);
      expect(debts, f.fileNo).toHaveLength(1);
      expect(debts[0]?.debit.toString()).toBe(amount);
      expect(debts[0]).toMatchObject({ sourceType: 'ReceivableFile', sourceId: f.id, customerId: customer.id });
    }
    expect(await debtOf(draft.id)).toHaveLength(0);
    expect(await debtOf(cancelled.id)).toHaveLength(0);

    // Dated to activation (else openedAt), and first in the file's history
    // even against a payment stamped the same instant.
    const activeLedger = await ledgerOf(active.id);
    expect(activeLedger.map((e) => e.entryType)).toEqual(['DEBT', 'COLLECTION']);
    expect(activeLedger[0]?.entryDate.toISOString().slice(0, 10)).toBe('2026-07-10');
    expect((await debtOf(noPlanDate.id))[0]?.entryDate.toISOString().slice(0, 10)).toBe('2026-06-01');

    // The statement now reads as the debt: 1000 owed, 600 after the 400.
    // Exact decimals, never floats (money rule).
    const net = (rows: Array<{ debit: Prisma.Decimal; credit: Prisma.Decimal }>) =>
      rows.reduce((s, e) => s.plus(e.debit).minus(e.credit), new Prisma.Decimal(0)).toFixed(2);
    expect(net(activeLedger)).toBe('600.00');
    expect(net(await ledgerOf(completed.id))).toBe('0.00');

    // One audit row per backfilled file, however often the migration runs.
    const audits = await prisma.auditLog.findMany({ where: { action: 'ledger.debt_backfill', entityId: { in: fileIds } } });
    expect(audits.map((a) => a.entityId).sort()).toEqual([active.id, completed.id, writtenOff.id, noPlanDate.id].sort());
  });
});
