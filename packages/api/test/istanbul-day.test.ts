import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { PrismaClient, Role as RoleType } from '@prisma/client';
import { Queue } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { uniqueTestPhone } from './support/identity.js';

// "Today" is the İstanbul calendar day everywhere (§4.2) — never the UTC
// day, which is still yesterday from 00:00 to 03:00 İstanbul time. Every
// instant below is fixed inside that window: 21:30 UTC on 10 March is
// 00:30 on 11 March in İstanbul.
const envPath = fileURLToPath(new URL('../.env', import.meta.url));
const match = /^DATABASE_URL="?(.*?)"?$/m.exec(readFileSync(envPath, 'utf-8'));
if (!match?.[1]) {
  throw new Error('istanbul-day.test.ts requires a real DATABASE_URL in packages/api/.env to run against');
}
process.env['DATABASE_URL'] = process.env['TEST_DATABASE_URL'] ?? match[1]; // TEST_DATABASE_URL: run against a separate test database

const NIGHT = new Date('2026-03-10T21:30:00.000Z'); // 00:30, 11 March, İstanbul
const TAG = `IST-${Date.now()}`;

describe('İstanbul calendar day helpers', () => {
  it('istanbulDate / istanbulDbDate roll over at 21:00 UTC, not at UTC midnight', async () => {
    const { istanbulDate, istanbulDbDate } = await import('../src/services/localDate.util.js');
    expect(istanbulDate(new Date('2026-03-10T20:59:59.999Z'))).toEqual({ year: 2026, month: 3, day: 10 });
    expect(istanbulDate(new Date('2026-03-10T21:00:00.000Z'))).toEqual({ year: 2026, month: 3, day: 11 });
    expect(istanbulDate(new Date('2026-12-31T22:00:00.000Z'))).toEqual({ year: 2027, month: 1, day: 1 });
    expect(istanbulDbDate(NIGHT).toISOString()).toBe('2026-03-11T00:00:00.000Z');
  });

  it("the web app's date-input default (istanbulIsoDay) is the İstanbul day too", async () => {
    const { istanbulIsoDay } = await import('@alacak-takip/shared');
    expect(istanbulIsoDay(NIGHT)).toBe('2026-03-11');
    expect(istanbulIsoDay(new Date('2026-10-31T21:15:00.000Z'))).toBe('2026-11-01'); // month boundary
    expect(istanbulIsoDay(new Date('2026-03-10T20:00:00.000Z'))).toBe('2026-03-10');
  });
});

describe('nightly schedule (BullMQ job schedulers)', () => {
  it('registers every entry in İstanbul time, removes stale pre-zone repeatables, and is idempotent', async () => {
    const { SWEEP_SCHEDULE, SWEEP_SCHEDULE_TZ, syncSweepSchedule } = await import('../src/jobs/schedule.js');
    const queue = new Queue(`${TAG}-sweep`, { connection: { url: process.env['REDIS_URL'] ?? 'redis://localhost:6379' } });
    try {
      // What earlier versions registered: a zone-less repeatable (host time).
      await queue.add('daily-status-sweep', {}, { repeat: { pattern: '5 0 * * *' } });

      const first = await syncSweepSchedule(queue);
      expect(first.removed).toHaveLength(1);

      const schedulers = await queue.getJobSchedulers();
      expect(schedulers.map((s) => s.key).sort()).toEqual(SWEEP_SCHEDULE.map((s) => s.name).sort());
      for (const { name, pattern } of SWEEP_SCHEDULE) {
        expect(schedulers.find((s) => s.key === name)).toMatchObject({ pattern, tz: SWEEP_SCHEDULE_TZ });
      }
      // Exactly one pending run per scheduler — the stale one's was cancelled.
      expect((await queue.getDelayed()).filter((j) => j.name === 'daily-status-sweep')).toHaveLength(1);

      const second = await syncSweepSchedule(queue);
      expect(second.removed).toEqual([]);
      expect(await queue.getJobSchedulersCount()).toBe(SWEEP_SCHEDULE.length);
    } finally {
      await queue.obliterate({ force: true });
      await queue.close();
    }
  });
});

describe('collection posting and cancellation in the 00:00–03:00 İstanbul window', () => {
  let prisma: PrismaClient;
  let Role: typeof RoleType;
  let collections: typeof import('../src/services/collection.service.js');
  let branchId: string;
  let agentId: string;
  let accountantId: string;
  let customerId: string;
  let fileId: string;
  let installmentId: string;

  beforeAll(async () => {
    ({ prisma } = await import('../src/db.js'));
    ({ Role } = await import('@prisma/client'));
    collections = await import('../src/services/collection.service.js');

    branchId = (await prisma.branch.create({ data: { code: `${TAG}-B`, name: `${TAG} Branch` } })).id;
    agentId = (await prisma.user.create({
      data: { email: `${TAG.toLowerCase()}@example.com`, passwordHash: 'x', fullName: `${TAG} Agent`, role: Role.COLLECTION_AGENT, branchId },
    })).id;
    // Cancelling is ACCOUNTING / GENERAL_MANAGER with COLLECTION_CANCEL,
    // checked in the service too.
    accountantId = (await prisma.user.create({
      data: { email: `${TAG.toLowerCase()}-acc@example.com`, passwordHash: 'x', fullName: `${TAG} Accountant`, role: Role.ACCOUNTING },
    })).id;
    await prisma.userPermission.create({ data: { userId: accountantId, permission: 'COLLECTION_CANCEL', grantedBy: accountantId } });
    customerId = (await prisma.customer.create({
      data: { customerNo: `${TAG}-C`, type: 'INDIVIDUAL', fullName: `${TAG} Customer`, phone: uniqueTestPhone(), branchId, assignedUserId: agentId },
    })).id;
    const file = await prisma.receivableFile.create({
      data: {
        fileNo: `${TAG}-F`, customerId, branchId, assignedUserId: agentId,
        type: 'TEDAVI', currency: 'TRY', totalAmount: '1000.00', status: 'ACTIVE', openedAt: new Date('2026-03-01T09:00:00.000Z'),
      },
    });
    fileId = file.id;
    const plan = await prisma.installmentPlan.create({
      data: { fileId, version: 1, planType: 'EQUAL', intervalType: 'MONTHLY', installmentCount: 1, status: 'ACTIVE', activatedAt: new Date('2026-03-01T09:00:00.000Z') },
    });
    // Due 10 March: yesterday in İstanbul at NIGHT, but still "today" in UTC.
    installmentId = (await prisma.installment.create({
      data: { planId: plan.id, seq: 1, dueDate: new Date('2026-03-10T00:00:00.000Z'), amount: '1000.00', paidAmount: '0.00', status: 'OVERDUE' },
    })).id;
  }, 30_000);

  afterAll(async () => {
    await prisma.collectionAllocation.deleteMany({ where: { installmentId } });
    const collectionIds = (await prisma.collection.findMany({ where: { fileId }, select: { id: true } })).map((c) => c.id);
    await prisma.domainEventLog.deleteMany({ where: { aggregateId: { in: collectionIds } } });
    await prisma.collection.deleteMany({ where: { fileId } });
    await prisma.installment.deleteMany({ where: { id: installmentId } });
    await prisma.installmentPlan.deleteMany({ where: { fileId } });
    await prisma.receivableFile.deleteMany({ where: { id: fileId } });
    await prisma.customer.deleteMany({ where: { id: customerId } });
    await prisma.userPermission.deleteMany({ where: { userId: accountantId } });
    await prisma.user.deleteMany({ where: { id: { in: [agentId, accountantId] } } });
    await prisma.branch.deleteMany({ where: { id: branchId } });
    await prisma.$disconnect();
  }, 30_000);

  it('a partial payment at 00:30 leaves yesterday-due installment PARTIAL_OVERDUE, and cancelling it returns OVERDUE — not PARTIAL / DUE_TODAY', async () => {
    const auth = { userId: agentId, role: Role.COLLECTION_AGENT, branchId, sessionId: randomUUID() };
    const meta = { ip: null, userAgent: null };

    // paidAt is İstanbul's "today" (11 March) — accepted as not-in-the-future
    // by the posting controls, which already used İstanbul's day.
    const posted = await collections.postCollection(
      auth,
      fileId,
      { amount: 400_00n, paidAt: { year: 2026, month: 3, day: 11 }, method: 'CASH', mode: { kind: 'AUTO' } },
      `${TAG}-post`,
      undefined,
      meta,
      NIGHT,
    );
    expect((await prisma.installment.findUniqueOrThrow({ where: { id: installmentId } })).status).toBe('PARTIAL_OVERDUE');

    const accountant = { userId: accountantId, role: Role.ACCOUNTING, branchId: null, sessionId: randomUUID() };
    await collections.cancelCollection(accountant, posted.id, 'night-window test', undefined, meta, NIGHT);
    expect((await prisma.installment.findUniqueOrThrow({ where: { id: installmentId } })).status).toBe('OVERDUE');
  });
});
