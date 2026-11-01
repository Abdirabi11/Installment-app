import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';

import { RECONCILIATION_CHECK_NAMES } from '@alacak-takip/shared';
import type { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { uniqueTestPhone } from './support/identity.js';

// Real-database integration suite — see reports.repository.test.ts for the
// full rationale (§16). Reconciliation is raw SQL comparing independently
// computed aggregates; nothing here can be verified against a mock.
const envPath = fileURLToPath(new URL('../.env', import.meta.url));
const envContent = readFileSync(envPath, 'utf-8');
const match = /^DATABASE_URL="?(.*?)"?$/m.exec(envContent);
if (!match?.[1]) {
  throw new Error('reconciliation.service.test.ts requires a real DATABASE_URL in packages/api/.env to run against');
}
process.env['DATABASE_URL'] = process.env['TEST_DATABASE_URL'] ?? match[1]; // TEST_DATABASE_URL: run against a separate test database

let prisma: PrismaClient;
let reconciliation: typeof import('../src/services/reconciliation.service.js');

const FIXTURE_TAG = `RECON-${Date.now()}`;
let branch: { id: string };
let customer: { id: string };

beforeAll(async () => {
  ({ prisma } = await import('../src/db.js'));
  reconciliation = await import('../src/services/reconciliation.service.js');

  branch = await prisma.branch.create({ data: { code: `${FIXTURE_TAG}-B`, name: `${FIXTURE_TAG} Branch` } });
  customer = await prisma.customer.create({
    data: { customerNo: `${FIXTURE_TAG}-C`, type: 'INDIVIDUAL', fullName: 'Reconciliation Test Customer', phone: uniqueTestPhone(), branchId: branch.id },
  });
}, 30_000);

afterAll(async () => {
  // Sweep whatever a failed test left behind under this fixture's branch
  // before the customer and branch go: an orphaned collection whose poster
  // no longer exists otherwise skews every later whole-database figure.
  const fileIds = (await prisma.receivableFile.findMany({ where: { branchId: branch.id }, select: { id: true } })).map((f) => f.id);
  const planIds = (await prisma.installmentPlan.findMany({ where: { fileId: { in: fileIds } }, select: { id: true } })).map((p) => p.id);
  const collectionIds = (await prisma.collection.findMany({ where: { fileId: { in: fileIds } }, select: { id: true } })).map((c) => c.id);
  await prisma.reconciliationFinding.deleteMany({ where: { entityId: { in: [...fileIds, ...planIds, ...collectionIds] } } });
  await prisma.domainEventLog.deleteMany({ where: { aggregateId: { in: [...fileIds, ...planIds, ...collectionIds] } } });
  await prisma.collectionAllocation.deleteMany({ where: { collectionId: { in: collectionIds } } });
  await prisma.collectionAllocation.deleteMany({ where: { installment: { planId: { in: planIds } } } });
  await prisma.ledgerEntry.deleteMany({ where: { customerId: customer.id } });
  await prisma.collection.deleteMany({ where: { id: { in: collectionIds } } });
  await prisma.customerAdvance.deleteMany({ where: { customerId: customer.id } });
  await prisma.installment.deleteMany({ where: { planId: { in: planIds } } });
  await prisma.installmentPlan.deleteMany({ where: { id: { in: planIds } } });
  await prisma.receivableFile.deleteMany({ where: { id: { in: fileIds } } });
  if (cachedUser) {
    await prisma.user.delete({ where: { id: cachedUser.id } });
  }
  await prisma.customer.delete({ where: { id: customer.id } });
  await prisma.branch.delete({ where: { id: branch.id } });
  await prisma.$disconnect();
});

const createFile = async (totalAmount: string, downPayment = '0.00') =>
  prisma.receivableFile.create({
    data: {
      fileNo: `${FIXTURE_TAG}-F${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      customerId: customer.id,
      branchId: branch.id,
      type: 'TEDAVI',
      currency: 'TRY',
      totalAmount,
      downPayment,
      status: 'ACTIVE',
    },
  });

const createActivePlan = async (fileId: string) =>
  prisma.installmentPlan.create({
    data: { fileId, version: 1, planType: 'EQUAL', intervalType: 'MONTHLY', installmentCount: 1, status: 'ACTIVE', activatedAt: new Date() },
  });

describe('reconciliation.service — checkInstallmentPaidAmount', () => {
  it('flags an installment whose cached paidAmount disagrees with the sum of its allocations', async () => {
    const file = await createFile('500.00');
    const plan = await createActivePlan(file.id);
    // paidAmount says 100.00 was paid, but no CollectionAllocation exists at
    // all — simulates cache drift the nightly job exists to catch.
    const installment = await prisma.installment.create({
      data: { planId: plan.id, seq: 1, dueDate: new Date(), amount: '500.00', paidAmount: '100.00', status: 'PARTIAL' },
    });

    const count = await reconciliation.checkInstallmentPaidAmount();
    expect(count).toBeGreaterThanOrEqual(1);

    const finding = await prisma.reconciliationFinding.findFirst({
      where: { checkName: 'INSTALLMENT_PAID_AMOUNT', entityId: installment.id },
    });
    expect(finding).not.toBeNull();
    expect(finding?.expected).toBe('10000'); // 100.00 TRY cached
    expect(finding?.actual).toBe('0'); // nothing actually allocated

    await prisma.reconciliationFinding.deleteMany({ where: { entityId: installment.id } });
    await prisma.installment.delete({ where: { id: installment.id } });
    await prisma.installmentPlan.delete({ where: { id: plan.id } });
    await prisma.receivableFile.delete({ where: { id: file.id } });
  });

  it('does not flag a correctly cached installment', async () => {
    const file = await createFile('500.00');
    const plan = await createActivePlan(file.id);
    const installment = await prisma.installment.create({
      data: { planId: plan.id, seq: 1, dueDate: new Date(), amount: '500.00', paidAmount: '0.00', status: 'PENDING' },
    });

    await reconciliation.checkInstallmentPaidAmount();
    const finding = await prisma.reconciliationFinding.findFirst({
      where: { checkName: 'INSTALLMENT_PAID_AMOUNT', entityId: installment.id },
    });
    expect(finding).toBeNull();

    await prisma.installment.delete({ where: { id: installment.id } });
    await prisma.installmentPlan.delete({ where: { id: plan.id } });
    await prisma.receivableFile.delete({ where: { id: file.id } });
  });
});

describe('reconciliation.service — checkCollectionAllocationSum', () => {
  it('flags a live collection whose allocations do not sum to its own amount', async () => {
    const file = await createFile('500.00');
    const plan = await createActivePlan(file.id);
    const installment = await prisma.installment.create({
      data: { planId: plan.id, seq: 1, dueDate: new Date(), amount: '500.00', paidAmount: '150.00', status: 'PARTIAL' },
    });
    const collection = await prisma.collection.create({
      data: {
        receiptNo: `${FIXTURE_TAG}-RCPT-${Date.now()}`,
        fileId: file.id,
        customerId: customer.id,
        amount: '200.00',
        currency: 'TRY',
        paidAt: new Date(),
        method: 'CASH',
        createdById: (await ensureUser()).id,
      },
    });
    // Only 150 of the 200 collected was actually allocated — INV-2 violation.
    await prisma.collectionAllocation.create({
      data: { collectionId: collection.id, installmentId: installment.id, amount: '150.00' },
    });

    const count = await reconciliation.checkCollectionAllocationSum();
    expect(count).toBeGreaterThanOrEqual(1);

    const finding = await prisma.reconciliationFinding.findFirst({
      where: { checkName: 'COLLECTION_ALLOCATION_SUM', entityId: collection.id },
    });
    expect(finding?.expected).toBe('20000'); // collection.amount = 200.00
    expect(finding?.actual).toBe('15000'); // only 150.00 allocated

    await prisma.reconciliationFinding.deleteMany({ where: { entityId: collection.id } });
    await prisma.collectionAllocation.deleteMany({ where: { collectionId: collection.id } });
    await prisma.collection.delete({ where: { id: collection.id } });
    await prisma.installment.delete({ where: { id: installment.id } });
    await prisma.installmentPlan.delete({ where: { id: plan.id } });
    await prisma.receivableFile.delete({ where: { id: file.id } });
  });

  it('does not flag a cancelled collection even though its live allocations no longer sum to its amount', async () => {
    const file = await createFile('500.00');
    const plan = await createActivePlan(file.id);
    const installment = await prisma.installment.create({
      data: { planId: plan.id, seq: 1, dueDate: new Date(), amount: '500.00', paidAmount: '0.00', status: 'PENDING' },
    });
    const collection = await prisma.collection.create({
      data: {
        receiptNo: `${FIXTURE_TAG}-RCPT-CANCEL-${Date.now()}`,
        fileId: file.id,
        customerId: customer.id,
        amount: '200.00',
        currency: 'TRY',
        paidAt: new Date(),
        method: 'CASH',
        createdById: (await ensureUser()).id,
        cancelledAt: new Date(),
      },
    });
    // Original + reversal, net zero — a cancelled collection's normal shape.
    await prisma.collectionAllocation.create({ data: { collectionId: collection.id, installmentId: installment.id, amount: '200.00' } });
    await prisma.collectionAllocation.create({ data: { collectionId: collection.id, installmentId: installment.id, amount: '-200.00', isReversal: true } });

    await reconciliation.checkCollectionAllocationSum();
    const finding = await prisma.reconciliationFinding.findFirst({
      where: { checkName: 'COLLECTION_ALLOCATION_SUM', entityId: collection.id },
    });
    expect(finding).toBeNull();

    await prisma.collectionAllocation.deleteMany({ where: { collectionId: collection.id } });
    await prisma.collection.delete({ where: { id: collection.id } });
    await prisma.installment.delete({ where: { id: installment.id } });
    await prisma.installmentPlan.delete({ where: { id: plan.id } });
    await prisma.receivableFile.delete({ where: { id: file.id } });
  });
});

// What plan activation books for a file (§5): its DEBT, the whole total.
const bookDebt = (file: { id: string; totalAmount: { toString(): string } }) =>
  prisma.ledgerEntry.create({
    data: {
      customerId: customer.id,
      fileId: file.id,
      entryDate: new Date(),
      entryType: 'DEBT',
      debit: file.totalAmount.toString(),
      currency: 'TRY',
      description: `${FIXTURE_TAG} debt`,
      sourceType: 'ReceivableFile',
      sourceId: file.id,
    },
  });

describe('reconciliation.service — checkFileLedgerBalance', () => {
  it('flags a file whose ledger movement disagrees with its installment-derived balance', async () => {
    const file = await createFile('1000.00');
    const plan = await createActivePlan(file.id);
    await bookDebt(file);
    const installment = await prisma.installment.create({
      data: { planId: plan.id, seq: 1, dueDate: new Date(), amount: '1000.00', paidAmount: '0.00', status: 'PENDING' },
    });
    // A phantom COLLECTION ledger credit with no matching installment
    // paydown — the ledger says 400 came in, the installments say nothing did.
    await prisma.ledgerEntry.create({
      data: {
        customerId: customer.id,
        fileId: file.id,
        entryDate: new Date(),
        entryType: 'COLLECTION',
        credit: '400.00',
        currency: 'TRY',
        description: `${FIXTURE_TAG} phantom credit`,
        sourceType: 'Test',
        sourceId: file.id,
      },
    });

    const count = await reconciliation.checkFileLedgerBalance();
    expect(count).toBeGreaterThanOrEqual(1);

    const finding = await prisma.reconciliationFinding.findFirst({
      where: { checkName: 'FILE_LEDGER_BALANCE', entityId: file.id },
    });
    expect(finding?.expected).toBe('100000'); // derived (installment) balance: 1000.00
    expect(finding?.actual).toBe('60000'); // ledger-implied balance: 1000 - 400 = 600.00

    await prisma.reconciliationFinding.deleteMany({ where: { entityId: file.id } });
    await prisma.ledgerEntry.deleteMany({ where: { fileId: file.id } });
    await prisma.installment.delete({ where: { id: installment.id } });
    await prisma.installmentPlan.delete({ where: { id: plan.id } });
    await prisma.receivableFile.delete({ where: { id: file.id } });
  });

  it('does not flag a file whose ledger holds just its DEBT and no payments', async () => {
    const file = await createFile('750.00');
    const plan = await createActivePlan(file.id);
    await bookDebt(file);
    const installment = await prisma.installment.create({
      data: { planId: plan.id, seq: 1, dueDate: new Date(), amount: '750.00', paidAmount: '0.00', status: 'PENDING' },
    });

    await reconciliation.checkFileLedgerBalance();
    const finding = await prisma.reconciliationFinding.findFirst({ where: { checkName: 'FILE_LEDGER_BALANCE', entityId: file.id } });
    expect(finding).toBeNull();

    await prisma.ledgerEntry.deleteMany({ where: { fileId: file.id } });
    await prisma.installment.delete({ where: { id: installment.id } });
    await prisma.installmentPlan.delete({ where: { id: plan.id } });
    await prisma.receivableFile.delete({ where: { id: file.id } });
  });
});

describe('reconciliation.service — checkFileLedgerBalance: the DEBT line itself', () => {
  // The ledger alone must say what a file owes (§12.3). An ACTIVE file with
  // no DEBT line — activated before the fix and never backfilled — cannot.
  it('flags an ACTIVE file whose ledger has no DEBT line', async () => {
    const file = await createFile('300.00');
    const plan = await createActivePlan(file.id);
    const installment = await prisma.installment.create({
      data: { planId: plan.id, seq: 1, dueDate: new Date(), amount: '300.00', paidAmount: '0.00', status: 'PENDING' },
    });

    await reconciliation.checkFileLedgerBalance();
    const finding = await prisma.reconciliationFinding.findFirst({ where: { checkName: 'FILE_LEDGER_BALANCE', entityId: file.id } });
    expect(finding).toMatchObject({ expected: '30000', actual: '0' });

    await prisma.reconciliationFinding.deleteMany({ where: { entityId: file.id } });
    await prisma.installment.delete({ where: { id: installment.id } });
    await prisma.installmentPlan.delete({ where: { id: plan.id } });
    await prisma.receivableFile.delete({ where: { id: file.id } });
  });
});

describe('reconciliation.service — checkPlanInv1', () => {
  it('flags an ACTIVE plan whose downPayment + installments does not equal the file total', async () => {
    const file = await createFile('500.00', '0.00');
    const plan = await createActivePlan(file.id);
    // Installments only sum to 400, not 500 — INV-1 violated.
    const installment = await prisma.installment.create({
      data: { planId: plan.id, seq: 1, dueDate: new Date(), amount: '400.00', paidAmount: '0.00', status: 'PENDING' },
    });

    const count = await reconciliation.checkPlanInv1();
    expect(count).toBeGreaterThanOrEqual(1);

    const finding = await prisma.reconciliationFinding.findFirst({ where: { checkName: 'PLAN_INV1', entityId: plan.id } });
    expect(finding?.expected).toBe('50000'); // file.totalAmount = 500.00
    expect(finding?.actual).toBe('40000'); // downPayment(0) + installments(400.00)

    await prisma.reconciliationFinding.deleteMany({ where: { entityId: plan.id } });
    await prisma.installment.delete({ where: { id: installment.id } });
    await prisma.installmentPlan.delete({ where: { id: plan.id } });
    await prisma.receivableFile.delete({ where: { id: file.id } });
  });

  it('does not flag a plan that satisfies INV-1 exactly', async () => {
    const file = await createFile('500.00', '100.00');
    const plan = await createActivePlan(file.id);
    const installment = await prisma.installment.create({
      data: { planId: plan.id, seq: 1, dueDate: new Date(), amount: '400.00', paidAmount: '0.00', status: 'PENDING' },
    });

    await reconciliation.checkPlanInv1();
    const finding = await prisma.reconciliationFinding.findFirst({ where: { checkName: 'PLAN_INV1', entityId: plan.id } });
    expect(finding).toBeNull();

    await prisma.installment.delete({ where: { id: installment.id } });
    await prisma.installmentPlan.delete({ where: { id: plan.id } });
    await prisma.receivableFile.delete({ where: { id: file.id } });
  });
});

describe('reconciliation.service — checkAdvanceUsedAmount', () => {
  it('flags a voided advance that was nevertheless used (only an untouched advance may be voided)', async () => {
    const advance = await prisma.customerAdvance.create({
      data: { customerId: customer.id, amount: '100.00', usedAmount: '25.00', currency: 'TRY', voidedAt: new Date() },
    });
    await reconciliation.checkAdvanceUsedAmount();
    const finding = await prisma.reconciliationFinding.findFirst({ where: { checkName: 'ADVANCE_USED_AMOUNT', entityId: advance.id } });
    expect(finding).not.toBeNull();
    await prisma.reconciliationFinding.deleteMany({ where: { entityId: advance.id } });
    await prisma.customerAdvance.delete({ where: { id: advance.id } });
  });

  it('flags a CustomerAdvance whose usedAmount exceeds its amount', async () => {
    const advance = await prisma.customerAdvance.create({
      data: { customerId: customer.id, amount: '100.00', usedAmount: '150.00', currency: 'TRY' },
    });

    const count = await reconciliation.checkAdvanceUsedAmount();
    expect(count).toBeGreaterThanOrEqual(1);

    const finding = await prisma.reconciliationFinding.findFirst({ where: { checkName: 'ADVANCE_USED_AMOUNT', entityId: advance.id } });
    expect(finding?.expected).toBe('10000');
    expect(finding?.actual).toBe('15000');

    await prisma.reconciliationFinding.deleteMany({ where: { entityId: advance.id } });
    await prisma.customerAdvance.delete({ where: { id: advance.id } });
  });

  it('does not flag a CustomerAdvance within its own balance', async () => {
    const advance = await prisma.customerAdvance.create({
      data: { customerId: customer.id, amount: '100.00', usedAmount: '40.00', currency: 'TRY' },
    });

    await reconciliation.checkAdvanceUsedAmount();
    const finding = await prisma.reconciliationFinding.findFirst({ where: { checkName: 'ADVANCE_USED_AMOUNT', entityId: advance.id } });
    expect(finding).toBeNull();

    await prisma.customerAdvance.delete({ where: { id: advance.id } });
  });
});

describe('reconciliation.service — down payments (no false alarms)', () => {
  it('a real plan activation with a down payment produces no finding on any check', async () => {
    const { activatePlan, createPlan } = await import('../src/services/plan.service.js');
    const { toLocalDate } = await import('../src/services/localDate.util.js');
    const agent = await ensureUser();
    const auth = { userId: agent.id, role: 'COLLECTION_AGENT' as const, branchId: branch.id, sessionId: randomUUID() };
    const file = await prisma.receivableFile.create({
      data: {
        fileNo: `${FIXTURE_TAG}-DP-${Date.now()}`,
        customerId: customer.id,
        branchId: branch.id,
        assignedUserId: agent.id,
        type: 'TEDAVI',
        currency: 'TRY',
        totalAmount: '1000.00',
        downPayment: '200.00',
        status: 'DRAFT',
      },
    });
    const firstDue = new Date(Date.now() + 30 * 24 * 3600 * 1000);
    const meta = { ip: null, userAgent: null };
    const plan = await createPlan(auth, file.id, { planType: 'EQUAL', count: 2, intervalType: 'MONTHLY', firstDueDate: toLocalDate(firstDue) }, undefined, meta);
    const now = new Date();
    await activatePlan(auth, file.id, plan.id, { downPaymentMethod: 'CASH' }, undefined, meta, now);

    // The shape that used to raise a false alarm every night: a live
    // down-payment collection with zero allocations.
    const downPayment = await prisma.collection.findFirstOrThrow({ where: { fileId: file.id, isDownPayment: true } });
    expect(downPayment.amount.toString()).toBe('200');
    expect(await prisma.collectionAllocation.count({ where: { collectionId: downPayment.id } })).toBe(0);

    const result = await reconciliation.runNightlyReconciliation(now);
    expect(Object.keys(result.byCheck).sort()).toEqual([...RECONCILIATION_CHECK_NAMES].sort());
    const installmentIds = (await prisma.installment.findMany({ where: { planId: plan.id }, select: { id: true } })).map((i) => i.id);
    const findings = await prisma.reconciliationFinding.findMany({
      where: { entityId: { in: [file.id, plan.id, downPayment.id, ...installmentIds] } },
    });
    expect(findings, JSON.stringify(findings)).toEqual([]);

    await prisma.domainEventLog.deleteMany({ where: { aggregateId: { in: [plan.id, downPayment.id, file.id] } } });
    await prisma.ledgerEntry.deleteMany({ where: { fileId: file.id } });
    await prisma.collection.delete({ where: { id: downPayment.id } });
    await prisma.installment.deleteMany({ where: { planId: plan.id } });
    await prisma.installmentPlan.delete({ where: { id: plan.id } });
    await prisma.receivableFile.delete({ where: { id: file.id } });
  });

  it('still flags a down payment that has allocations — it must have none', async () => {
    const file = await createFile('1000.00', '200.00');
    const plan = await createActivePlan(file.id);
    const installment = await prisma.installment.create({
      data: { planId: plan.id, seq: 1, dueDate: new Date(), amount: '800.00', paidAmount: '200.00', status: 'PARTIAL' },
    });
    const collection = await prisma.collection.create({
      data: {
        receiptNo: `${FIXTURE_TAG}-RCPT-DP-${Date.now()}`,
        fileId: file.id,
        customerId: customer.id,
        amount: '200.00',
        currency: 'TRY',
        paidAt: new Date(),
        method: 'CASH',
        isDownPayment: true,
        createdById: (await ensureUser()).id,
      },
    });
    await prisma.collectionAllocation.create({ data: { collectionId: collection.id, installmentId: installment.id, amount: '200.00' } });

    await reconciliation.checkCollectionAllocationSum();
    const finding = await prisma.reconciliationFinding.findFirst({ where: { checkName: 'COLLECTION_ALLOCATION_SUM', entityId: collection.id } });
    expect(finding?.expected).toBe('0');
    expect(finding?.actual).toBe('20000');

    await prisma.reconciliationFinding.deleteMany({ where: { entityId: { in: [collection.id, installment.id] } } });
    await prisma.collectionAllocation.deleteMany({ where: { collectionId: collection.id } });
    await prisma.collection.delete({ where: { id: collection.id } });
    await prisma.installment.delete({ where: { id: installment.id } });
    await prisma.installmentPlan.delete({ where: { id: plan.id } });
    await prisma.receivableFile.delete({ where: { id: file.id } });
  });
});

describe('reconciliation.service — checkActivePlanCount (INV-5)', () => {
  const findingFor = (fileId: string) => prisma.reconciliationFinding.findFirst({ where: { checkName: 'ACTIVE_PLAN_COUNT', entityId: fileId } });

  it('flags an ACTIVE file with no ACTIVE plan, and a DRAFT file that has one', async () => {
    const orphan = await createFile('500.00'); // ACTIVE, no plan at all
    const draft = await prisma.receivableFile.update({ where: { id: (await createFile('500.00')).id }, data: { status: 'DRAFT' } });
    const draftPlan = await createActivePlan(draft.id);

    await reconciliation.checkActivePlanCount();
    const orphanFinding = await findingFor(orphan.id);
    expect(orphanFinding?.expected).toBe('1');
    expect(orphanFinding?.actual).toBe('0');
    expect(orphanFinding?.note).toBe('fileStatus=ACTIVE');
    const draftFinding = await findingFor(draft.id);
    expect(draftFinding?.expected).toBe('0');
    expect(draftFinding?.actual).toBe('1');

    await prisma.reconciliationFinding.deleteMany({ where: { entityId: { in: [orphan.id, draft.id] } } });
    await prisma.installmentPlan.delete({ where: { id: draftPlan.id } });
    await prisma.receivableFile.deleteMany({ where: { id: { in: [orphan.id, draft.id] } } });
  });

  it('does not flag an ACTIVE file with exactly one ACTIVE plan, or a COMPLETED file that kept its plan', async () => {
    const active = await createFile('500.00');
    const activePlan = await createActivePlan(active.id);
    const completed = await prisma.receivableFile.update({ where: { id: (await createFile('500.00')).id }, data: { status: 'COMPLETED' } });
    const completedPlan = await createActivePlan(completed.id);

    await reconciliation.checkActivePlanCount();
    expect(await findingFor(active.id)).toBeNull();
    expect(await findingFor(completed.id)).toBeNull();

    await prisma.installmentPlan.deleteMany({ where: { id: { in: [activePlan.id, completedPlan.id] } } });
    await prisma.receivableFile.deleteMany({ where: { id: { in: [active.id, completed.id] } } });
  });

  it('a second ACTIVE plan cannot even be written — the partial unique index is the other half of INV-5', async () => {
    const file = await createFile('500.00');
    const plan = await createActivePlan(file.id);
    await expect(
      prisma.installmentPlan.create({
        data: { fileId: file.id, version: 2, planType: 'EQUAL', intervalType: 'MONTHLY', installmentCount: 1, status: 'ACTIVE', activatedAt: new Date() },
      }),
    ).rejects.toThrow();

    await prisma.installmentPlan.delete({ where: { id: plan.id } });
    await prisma.receivableFile.delete({ where: { id: file.id } });
  });
});

describe('reconciliation.service — checkInstallmentStatus', () => {
  const day = (offsetDays: number): Date => {
    const d = new Date();
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + offsetDays));
  };

  it('flags and repairs stale statuses — including PAID vs PAID_EARLY, which depends on the first payment date — and leaves correct ones alone', async () => {
    const { toLocalDate } = await import('../src/services/localDate.util.js');
    const today = toLocalDate(new Date());
    const file = await createFile('900.00');
    const plan = await createActivePlan(file.id);

    // Unpaid, due 5 days ago, still says PENDING: the daily sweep missed it.
    const stale = await prisma.installment.create({
      data: { planId: plan.id, seq: 1, dueDate: day(-5), amount: '300.00', paidAmount: '0.00', status: 'PENDING' },
    });
    // Fully paid 10 days before its due date, but recorded as plain PAID.
    const early = await prisma.installment.create({
      data: { planId: plan.id, seq: 2, dueDate: day(20), amount: '300.00', paidAmount: '300.00', status: 'PAID' },
    });
    const collection = await prisma.collection.create({
      data: {
        receiptNo: `${FIXTURE_TAG}-RCPT-ST-${Date.now()}`,
        fileId: file.id,
        customerId: customer.id,
        amount: '300.00',
        currency: 'TRY',
        paidAt: day(10),
        method: 'CASH',
        createdById: (await ensureUser()).id,
      },
    });
    await prisma.collectionAllocation.create({ data: { collectionId: collection.id, installmentId: early.id, amount: '300.00' } });
    // Correct as stored.
    const fine = await prisma.installment.create({
      data: { planId: plan.id, seq: 3, dueDate: day(40), amount: '300.00', paidAmount: '0.00', status: 'PENDING' },
    });

    await reconciliation.checkInstallmentStatus(today);

    const staleFinding = await prisma.reconciliationFinding.findFirst({ where: { checkName: 'INSTALLMENT_STATUS', entityId: stale.id } });
    expect(staleFinding?.expected).toBe('OVERDUE');
    expect(staleFinding?.actual).toBe('PENDING');
    expect(staleFinding?.note).toBe('status recomputed (§12.3)');
    const earlyFinding = await prisma.reconciliationFinding.findFirst({ where: { checkName: 'INSTALLMENT_STATUS', entityId: early.id } });
    expect(earlyFinding?.expected).toBe('PAID_EARLY');
    expect(earlyFinding?.actual).toBe('PAID');
    expect(await prisma.reconciliationFinding.findFirst({ where: { checkName: 'INSTALLMENT_STATUS', entityId: fine.id } })).toBeNull();

    // Repaired in place (§12.3's one exception to "never auto-repair")…
    expect((await prisma.installment.findUniqueOrThrow({ where: { id: stale.id } })).status).toBe('OVERDUE');
    expect((await prisma.installment.findUniqueOrThrow({ where: { id: early.id } })).status).toBe('PAID_EARLY');
    // …so the next run finds nothing more to say about them.
    await prisma.reconciliationFinding.deleteMany({ where: { entityId: { in: [stale.id, early.id] } } });
    await reconciliation.checkInstallmentStatus(today);
    expect(await prisma.reconciliationFinding.count({ where: { entityId: { in: [stale.id, early.id] } } })).toBe(0);

    await prisma.collectionAllocation.deleteMany({ where: { collectionId: collection.id } });
    await prisma.collection.delete({ where: { id: collection.id } });
    await prisma.installment.deleteMany({ where: { planId: plan.id } });
    await prisma.installmentPlan.delete({ where: { id: plan.id } });
    await prisma.receivableFile.delete({ where: { id: file.id } });
  });

  it('ignores installments of plans that are not ACTIVE', async () => {
    const { toLocalDate } = await import('../src/services/localDate.util.js');
    const file = await createFile('300.00');
    const plan = await prisma.installmentPlan.create({
      data: { fileId: file.id, version: 1, planType: 'EQUAL', intervalType: 'MONTHLY', installmentCount: 1, status: 'SUPERSEDED' },
    });
    const old = await prisma.installment.create({
      data: { planId: plan.id, seq: 1, dueDate: day(-5), amount: '300.00', paidAmount: '0.00', status: 'PENDING' },
    });

    await reconciliation.checkInstallmentStatus(toLocalDate(new Date()));
    expect(await prisma.reconciliationFinding.findFirst({ where: { entityId: old.id } })).toBeNull();
    expect((await prisma.installment.findUniqueOrThrow({ where: { id: old.id } })).status).toBe('PENDING');

    await prisma.installment.delete({ where: { id: old.id } });
    await prisma.installmentPlan.delete({ where: { id: plan.id } });
    await prisma.receivableFile.delete({ where: { id: file.id } });
  });
});

describe('reconciliation.service — runNightlyReconciliation: metric and alert', () => {
  it('runs every check, adds each check’s count to reconciliation_mismatches_total, stamps the last run, and raises one alert line', async () => {
    const { reconciliationMismatchesTotal, reconciliationLastRunTimestamp } = await import('../src/observability/metrics.js');
    const { logger } = await import('../src/observability/logger.js');
    const valueFor = async (check: string): Promise<number> =>
      (await reconciliationMismatchesTotal.get()).values.find((v) => v.labels['check'] === check)?.value ?? 0;

    // A guaranteed mismatch, so the alert path is exercised deterministically.
    const orphan = await createFile('500.00');
    const before = await valueFor('ACTIVE_PLAN_COUNT');
    const fatal = vi.spyOn(logger, 'fatal');
    const now = new Date();

    const result = await reconciliation.runNightlyReconciliation(now);

    // The seven §12.3 checks, WRITTEN_OFF_BALANCE, and the plan-version /
    // change-request checks (client, 2026-11-01).
    expect(Object.keys(result.byCheck).sort()).toEqual(
      [
        'ACTIVE_PLAN_COUNT',
        'ADVANCE_USED_AMOUNT',
        'APPROVED_REQUEST_RESULT',
        'COLLECTION_ALLOCATION_SUM',
        'FILE_LEDGER_BALANCE',
        'INSTALLMENT_PAID_AMOUNT',
        'INSTALLMENT_STATUS',
        'PLAN_INV1',
        'SINGLE_PENDING_REQUEST',
        'SUPERSEDED_PLAN_SUCCESSOR',
        'WRITTEN_OFF_BALANCE',
      ].sort(),
    );
    expect(result.totalMismatches).toBe(Object.values(result.byCheck).reduce((s, n) => s + n, 0));
    expect(result.byCheck.ACTIVE_PLAN_COUNT).toBeGreaterThanOrEqual(1);
    expect((await valueFor('ACTIVE_PLAN_COUNT')) - before).toBe(result.byCheck.ACTIVE_PLAN_COUNT);
    expect((await reconciliationLastRunTimestamp.get()).values[0]?.value).toBe(Math.floor(now.getTime() / 1000));

    const alerts = fatal.mock.calls.filter(([fields]) => (fields as { alert?: string }).alert === 'RECONCILIATION_MISMATCH');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.[0]).toMatchObject({ totalMismatches: result.totalMismatches });
    expect((alerts[0]?.[0] as { checksFailing: string[] }).checksFailing).toContain('ACTIVE_PLAN_COUNT');
    fatal.mockRestore();

    await prisma.reconciliationFinding.deleteMany({ where: { entityId: orphan.id } });
    await prisma.receivableFile.delete({ where: { id: orphan.id } });
  });

  it('serves the metric on the internal /metrics endpoint', async () => {
    const { startMetricsServer } = await import('../src/observability/metrics.js');
    const server = startMetricsServer(0);
    await new Promise<void>((resolve) => (server.listening ? resolve() : server.once('listening', resolve)));
    const { port } = server.address() as AddressInfo;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/metrics`);
      expect(res.status).toBe(200);
      const body = await res.text();
      expect(body).toContain('# TYPE reconciliation_mismatches_total counter');
      expect(body).toMatch(/reconciliation_mismatches_total\{check="ACTIVE_PLAN_COUNT"\} \d+/);
      expect(body).toContain('reconciliation_last_run_timestamp_seconds');
      expect((await fetch(`http://127.0.0.1:${port}/other`)).status).toBe(404);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

let cachedUser: { id: string } | undefined;
async function ensureUser(): Promise<{ id: string }> {
  cachedUser ??= await prisma.user.create({
    data: { email: `${FIXTURE_TAG.toLowerCase()}@example.com`, passwordHash: 'x', fullName: 'Reconciliation Test User', role: 'COLLECTION_AGENT', branchId: branch.id },
  });
  return cachedUser;
}
