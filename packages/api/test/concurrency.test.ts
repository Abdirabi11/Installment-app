import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { Prisma, PrismaClient, Role as RoleType } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Real-database integration test — see reports.repository.test.ts for the
// full rationale. §22's "prove the invariants hold under extreme
// concurrency" claim is meaningless against anything but a live Postgres:
// row locking, MVCC visibility and deadlock behaviour are exactly the
// things a mock cannot reproduce.
const envPath = fileURLToPath(new URL('../.env', import.meta.url));
const envContent = readFileSync(envPath, 'utf-8');
const match = /^DATABASE_URL="?(.*?)"?$/m.exec(envContent);
if (!match?.[1]) {
  throw new Error('concurrency.test.ts requires a real DATABASE_URL in packages/api/.env to run against');
}
process.env['DATABASE_URL'] = match[1];

let prisma: PrismaClient;
let Role: typeof RoleType;
let postCollection: typeof import('../src/services/collection.service.js').postCollection;
let DomainError: typeof import('../src/security/errors.js').DomainError;

const FIXTURE_TAG = `CONC-${Date.now()}`;
const N = 10;

let branch: { id: string };
let agent: { id: string };
let customer: { id: string };

const minorUnits = (d: Prisma.Decimal): bigint => BigInt(d.mul(100).toFixed(0));

const createFileWithOneInstallment = async (amount: string) => {
  const tag = `${FIXTURE_TAG}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const file = await prisma.receivableFile.create({
    data: {
      fileNo: `${tag}-F`,
      customerId: customer.id,
      branchId: branch.id,
      assignedUserId: agent.id,
      type: 'PRODUCT',
      currency: 'TRY',
      totalAmount: amount,
      status: 'ACTIVE',
    },
  });
  const plan = await prisma.installmentPlan.create({
    data: { fileId: file.id, version: 1, planType: 'EQUAL', intervalType: 'MONTHLY', installmentCount: 1, status: 'ACTIVE', activatedAt: new Date() },
  });
  const installment = await prisma.installment.create({
    data: { planId: plan.id, seq: 1, dueDate: new Date(), amount, paidAmount: '0.00', status: 'DUE_TODAY' },
  });
  return { file, plan, installment, tag };
};

const deleteFileFixture = async (fixture: { file: { id: string }; plan: { id: string }; installment: { id: string } }) => {
  await prisma.collectionAllocation.deleteMany({ where: { installmentId: fixture.installment.id } });
  const collectionIds = (await prisma.collection.findMany({ where: { fileId: fixture.file.id }, select: { id: true } })).map((c) => c.id);
  await prisma.domainEventLog.deleteMany({ where: { aggregateId: { in: collectionIds } } });
  await prisma.collection.deleteMany({ where: { fileId: fixture.file.id } });
  await prisma.installment.delete({ where: { id: fixture.installment.id } });
  await prisma.installmentPlan.delete({ where: { id: fixture.plan.id } });
  await prisma.receivableFile.delete({ where: { id: fixture.file.id } });
};

beforeAll(async () => {
  ({ prisma } = await import('../src/db.js'));
  ({ Role } = await import('@prisma/client'));
  ({ postCollection } = await import('../src/services/collection.service.js'));
  ({ DomainError } = await import('../src/security/errors.js'));

  branch = await prisma.branch.create({ data: { code: `${FIXTURE_TAG}-B`, name: `${FIXTURE_TAG} Branch` } });
  agent = await prisma.user.create({
    data: { email: `${FIXTURE_TAG.toLowerCase()}@example.com`, passwordHash: 'x', fullName: 'Concurrency Test Agent', role: Role.COLLECTION_AGENT, branchId: branch.id },
  });
  customer = await prisma.customer.create({
    data: { customerNo: `${FIXTURE_TAG}-C`, type: 'INDIVIDUAL', fullName: 'Concurrency Test Customer', phone: '5559998888', branchId: branch.id, assignedUserId: agent.id },
  });
}, 30_000);

afterAll(async () => {
  await prisma.customer.delete({ where: { id: customer.id } });
  await prisma.user.delete({ where: { id: agent.id } });
  await prisma.branch.delete({ where: { id: branch.id } });
  await prisma.$disconnect();
});

describe('extreme concurrency — N parallel postCollection against one ReceivableFile', () => {
  it(
    'exact-payoff race: exactly one posting succeeds, the file completes atomically, the rest are cleanly rejected — never corrupted, never deadlocked',
    async () => {
      const { file, plan, installment } = await createFileWithOneInstallment('1000.00');
      const INSTALLMENT_AMOUNT = 1000_00n;
      const auth = { userId: agent.id, role: Role.COLLECTION_AGENT, branchId: branch.id, sessionId: randomUUID() };
      const today = { year: new Date().getUTCFullYear(), month: new Date().getUTCMonth() + 1, day: new Date().getUTCDate() };

      // All N requests attempt to pay the exact same 1000.00 installment in
      // full, at the exact same instant. Only the request that acquires the
      // InstallmentPlan row lock first can actually consume the capacity;
      // paying it in full also brings the file's balance to zero, which
      // recomputeInstallmentsAndFile flips to status COMPLETED in that same
      // atomic commit. Every other request, once unblocked, re-reads the
      // file under ReadCommitted and sees that committed COMPLETED status
      // *before* it ever gets to the remainder/allocation logic —
      // postCollectionCore's own status gate rejects it with FILE_NOT_ACTIVE.
      // That clean rejection, not a crash and not a silent double-allocation,
      // is the proof the lock held.
      const results = await Promise.allSettled(
        Array.from({ length: N }, (_, i) =>
          postCollection(
            auth,
            file.id,
            { amount: INSTALLMENT_AMOUNT, paidAt: today, method: 'CASH', mode: { kind: 'AUTO' } },
            `${FIXTURE_TAG}-exact-${i}`,
            undefined,
            { ip: null, userAgent: null },
            new Date(),
          ),
        ),
      );

      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected');

      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(N - 1);

      // Every rejection must be the expected business-rule error, never a
      // raw Postgres deadlock (40P01) or any other infrastructure failure —
      // that would mean the lock ordering isn't actually deadlock-free.
      for (const r of rejected) {
        if (r.status !== 'rejected') continue;
        expect(r.reason).toBeInstanceOf(DomainError);
        expect((r.reason as InstanceType<typeof DomainError>).code).toBe('FILE_NOT_ACTIVE');
      }

      // The installment cache: paid exactly once, exactly the full amount —
      // never double-paid, never partially corrupted by a losing request.
      const installmentAfter = await prisma.installment.findUniqueOrThrow({ where: { id: installment.id } });
      expect(installmentAfter.paidAmount.toString()).toBe('1000');
      expect(['PAID', 'PAID_EARLY']).toContain(installmentAfter.status);

      const fileAfter = await prisma.receivableFile.findUniqueOrThrow({ where: { id: file.id } });
      expect(fileAfter.status).toBe('COMPLETED');

      // Exactly one Collection row exists — the other nine transactions
      // rolled back before ever calling tx.collection.create.
      const collections = await prisma.collection.findMany({ where: { fileId: file.id } });
      expect(collections).toHaveLength(1);
      expect(collections[0]?.amount.toString()).toBe('1000');

      // Σ CollectionAllocation === Σ successful Collection.amount, exactly —
      // INV-2 holding under contention, not just in isolation.
      const allocations = await prisma.collectionAllocation.findMany({ where: { installmentId: installment.id } });
      const allocatedSum = allocations.reduce((sum, a) => sum + minorUnits(a.amount), 0n);
      const collectedSum = collections.reduce((sum, c) => sum + minorUnits(c.amount), 0n);
      expect(allocatedSum).toBe(collectedSum);
      expect(allocatedSum).toBe(INSTALLMENT_AMOUNT);

      await deleteFileFixture({ file, plan, installment });
    },
    30_000,
  );

  it(
    'partial-capacity race: capacity for exactly 3 of 10 non-divisor payments is consumed without ever exceeding it',
    async () => {
      // 500.00 of capacity, 10 concurrent attempts of 150.00 each (1500.00
      // attempted — 3x the capacity). 150 does not evenly divide 500, so
      // this also proves the "reject rather than silently partially apply"
      // rule: the 4th (and every later) winner-of-the-lock would only have
      // 50.00 of capacity left, produce a 100.00 remainder with no
      // disposition, and roll back entirely rather than allocating the 50
      // it technically could have. Capacity conservation must hold exactly
      // regardless of which specific 3 of the 10 requests happen to win the
      // race — the count is deterministic even though the winners aren't.
      const { file, plan, installment } = await createFileWithOneInstallment('500.00');
      const PAYMENT_AMOUNT = 150_00n;
      const auth = { userId: agent.id, role: Role.COLLECTION_AGENT, branchId: branch.id, sessionId: randomUUID() };
      const today = { year: new Date().getUTCFullYear(), month: new Date().getUTCMonth() + 1, day: new Date().getUTCDate() };

      const results = await Promise.allSettled(
        Array.from({ length: N }, (_, i) =>
          postCollection(
            auth,
            file.id,
            { amount: PAYMENT_AMOUNT, paidAt: today, method: 'CASH', mode: { kind: 'AUTO' } },
            `${FIXTURE_TAG}-partial-${i}`,
            undefined,
            { ip: null, userAgent: null },
            new Date(),
          ),
        ),
      );

      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected');

      // floor(500/150) = 3 — never more, never fewer.
      expect(fulfilled).toHaveLength(3);
      expect(rejected).toHaveLength(N - 3);

      for (const r of rejected) {
        if (r.status !== 'rejected') continue;
        expect(r.reason).toBeInstanceOf(DomainError);
        expect((r.reason as InstanceType<typeof DomainError>).code).toBe('REMAINDER_DISPOSITION_REQUIRED');
      }

      // File never reaches zero balance (450 of 500 collected), so it never
      // completes — the rejections here are the allocation/remainder rule,
      // not the file-status gate from the exact-payoff scenario above.
      const fileAfter = await prisma.receivableFile.findUniqueOrThrow({ where: { id: file.id } });
      expect(fileAfter.status).toBe('ACTIVE');

      const installmentAfter = await prisma.installment.findUniqueOrThrow({ where: { id: installment.id } });
      expect(installmentAfter.paidAmount.toString()).toBe('450'); // 3 × 150.00, never 500+ (would over-allocate)

      const collections = await prisma.collection.findMany({ where: { fileId: file.id } });
      expect(collections).toHaveLength(3);

      const allocations = await prisma.collectionAllocation.findMany({ where: { installmentId: installment.id } });
      const allocatedSum = allocations.reduce((sum, a) => sum + minorUnits(a.amount), 0n);
      const collectedSum = collections.reduce((sum, c) => sum + minorUnits(c.amount), 0n);
      expect(allocatedSum).toBe(collectedSum);
      expect(allocatedSum).toBe(3n * PAYMENT_AMOUNT);

      await deleteFileFixture({ file, plan, installment });
    },
    30_000,
  );
});
