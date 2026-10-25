import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { Prisma, PrismaClient, Role as RoleType } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { uniqueTestPhone } from './support/identity.js';






const envPath = fileURLToPath(new URL('../.env', import.meta.url));
const envContent = readFileSync(envPath, 'utf-8');
const match = /^DATABASE_URL="?(.*?)"?$/m.exec(envContent);
if (!match?.[1]) {
  throw new Error('concurrency.test.ts requires a real DATABASE_URL in packages/api/.env to run against');
}
process.env['DATABASE_URL'] = process.env['TEST_DATABASE_URL'] ?? match[1]; 

let prisma: PrismaClient;
let Role: typeof RoleType;
let postCollection: typeof import('../src/services/collection.service.js').postCollection;
let cancelCollection: typeof import('../src/services/collection.service.js').cancelCollection;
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
      type: 'TEDAVI',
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
  ({ postCollection, cancelCollection } = await import('../src/services/collection.service.js'));
  ({ DomainError } = await import('../src/security/errors.js'));

  branch = await prisma.branch.create({ data: { code: `${FIXTURE_TAG}-B`, name: `${FIXTURE_TAG} Branch` } });
  agent = await prisma.user.create({
    data: { email: `${FIXTURE_TAG.toLowerCase()}@example.com`, passwordHash: 'x', fullName: 'Concurrency Test Agent', role: Role.COLLECTION_AGENT, branchId: branch.id },
  });
  customer = await prisma.customer.create({
    data: { customerNo: `${FIXTURE_TAG}-C`, type: 'INDIVIDUAL', fullName: 'Concurrency Test Customer', phone: uniqueTestPhone(), branchId: branch.id, assignedUserId: agent.id },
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

      
      
      
      for (const r of rejected) {
        if (r.status !== 'rejected') continue;
        expect(r.reason).toBeInstanceOf(DomainError);
        expect((r.reason as InstanceType<typeof DomainError>).code).toBe('FILE_NOT_ACTIVE');
      }

      
      
      const installmentAfter = await prisma.installment.findUniqueOrThrow({ where: { id: installment.id } });
      expect(installmentAfter.paidAmount.toString()).toBe('1000');
      expect(['PAID', 'PAID_EARLY']).toContain(installmentAfter.status);

      const fileAfter = await prisma.receivableFile.findUniqueOrThrow({ where: { id: file.id } });
      expect(fileAfter.status).toBe('COMPLETED');

      
      
      const collections = await prisma.collection.findMany({ where: { fileId: file.id } });
      expect(collections).toHaveLength(1);
      expect(collections[0]?.amount.toString()).toBe('1000');

      
      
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

      
      expect(fulfilled).toHaveLength(3);
      expect(rejected).toHaveLength(N - 3);

      for (const r of rejected) {
        if (r.status !== 'rejected') continue;
        expect(r.reason).toBeInstanceOf(DomainError);
        expect((r.reason as InstanceType<typeof DomainError>).code).toBe('REMAINDER_DISPOSITION_REQUIRED');
      }

      
      
      
      const fileAfter = await prisma.receivableFile.findUniqueOrThrow({ where: { id: file.id } });
      expect(fileAfter.status).toBe('ACTIVE');

      const installmentAfter = await prisma.installment.findUniqueOrThrow({ where: { id: installment.id } });
      expect(installmentAfter.paidAmount.toString()).toBe('450'); 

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

describe('lock ordering — postCollection racing cancelCollection on one ReceivableFile', () => {
  it(
    'payoff vs cancel: both commit in either order, never deadlock, and the installment cache matches its allocations',
    async () => {
      
      
      
      
      
      
      
      
      
      
      const ROUNDS = 15;
      const auth = { userId: agent.id, role: Role.COLLECTION_AGENT, branchId: branch.id, sessionId: randomUUID() };
      const today = { year: new Date().getUTCFullYear(), month: new Date().getUTCMonth() + 1, day: new Date().getUTCDate() };

      for (let round = 0; round < ROUNDS; round++) {
        const fixture = await createFileWithOneInstallment('1000.00');
        const { file, installment } = fixture;

        
        const seed = await postCollection(
          auth,
          file.id,
          { amount: 400_00n, paidAt: today, method: 'CASH', mode: { kind: 'AUTO' } },
          `${FIXTURE_TAG}-race-seed-${round}`,
          undefined,
          { ip: null, userAgent: null },
          new Date(),
        );

        
        
        
        
        
        const results = await Promise.allSettled([
          postCollection(
            auth,
            file.id,
            { amount: 600_00n, paidAt: today, method: 'CASH', mode: { kind: 'AUTO' } },
            `${FIXTURE_TAG}-race-payoff-${round}`,
            undefined,
            { ip: null, userAgent: null },
            new Date(),
          ),
          cancelCollection(auth, seed.id, 'lock-order race test', undefined, { ip: null, userAgent: null }, new Date()),
        ]);

        const failures = results.flatMap((r) => (r.status === 'rejected' ? [r.reason as unknown] : []));
        expect(failures, `round ${round}: ${failures.map(String).join(' | ')}`).toEqual([]);

        const installmentAfter = await prisma.installment.findUniqueOrThrow({ where: { id: installment.id } });
        expect(installmentAfter.paidAmount.toString()).toBe('600');

        const fileAfter = await prisma.receivableFile.findUniqueOrThrow({ where: { id: file.id } });
        expect(fileAfter.status).toBe('ACTIVE');

        
        
        const allocations = await prisma.collectionAllocation.findMany({ where: { installmentId: installment.id } });
        const allocatedSum = allocations.reduce((sum, a) => sum + minorUnits(a.amount), 0n);
        const standing = await prisma.collection.findMany({ where: { fileId: file.id, cancelledAt: null } });
        const standingSum = standing.reduce((sum, c) => sum + minorUnits(c.amount), 0n);
        expect(allocatedSum).toBe(600_00n);
        expect(standingSum).toBe(600_00n);

        await deleteFileFixture(fixture);
      }
    },
    120_000,
  );
});
