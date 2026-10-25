import {
  bucketFor,
  CURRENT_BUCKET,
  DEFAULT_AGING_BUCKETS,
  deriveInstallmentStatus,
  overdueDays,
  type AgingBucketConfig,
  type LocalDate,
} from '@alacak-takip/domain';
import { Prisma, type InstallmentStatus } from '@prisma/client';

import { prisma } from '../db.js';
import { toLocalDate } from './localDate.util.js';
import { decimalToMinorUnits } from './money.util.js';









export const SWEEP_CHUNK_SIZE = 1000;

export type DailyStatusSweepResult = { installmentsUpdated: number; filesCompleted: number };






















export const dailyStatusSweep = async (
  today: LocalDate,
  now: Date,
  chunkSize: number = SWEEP_CHUNK_SIZE,
): Promise<DailyStatusSweepResult> => {
  let installmentsUpdated = 0;
  let filesCompleted = 0;
  let cursor: string | undefined;

  for (;;) {
    const chunk = await prisma.installment.findMany({
      where: {
        status: { in: ['PENDING', 'DUE_TODAY', 'PARTIAL'] },
        plan: { status: 'ACTIVE' },
        ...(cursor !== undefined ? { id: { gt: cursor } } : {}),
      },
      select: {
        id: true,
        amount: true,
        paidAmount: true,
        dueDate: true,
        carriedDueDate: true,
        status: true,
        plan: { select: { fileId: true } },
      },
      orderBy: { id: 'asc' },
      take: chunkSize,
    });
    const last = chunk.at(-1);
    if (!last) break;
    cursor = last.id;

    
    
    const transitions = new Map<string, { from: InstallmentStatus; to: InstallmentStatus; ids: string[] }>();
    const affectedFileIds = new Set<string>();
    for (const installment of chunk) {
      const newStatus = deriveInstallmentStatus({
        amount: decimalToMinorUnits(installment.amount),
        paidAmount: decimalToMinorUnits(installment.paidAmount),
        
        
        
        dueDate: toLocalDate(installment.carriedDueDate ?? installment.dueDate),
        firstAllocationDate: null,
        today,
        cancelled: false,
      });
      if (newStatus === installment.status) continue;

      const key = `${installment.status}->${newStatus}`;
      const group = transitions.get(key) ?? { from: installment.status, to: newStatus, ids: [] };
      group.ids.push(installment.id);
      transitions.set(key, group);
      affectedFileIds.add(installment.plan.fileId);
    }

    if (transitions.size > 0) {
      const results = await prisma.$transaction(
        [...transitions.values()].map(({ from, to, ids }) =>
          prisma.installment.updateMany({ where: { id: { in: ids }, status: from }, data: { status: to } }),
        ),
      );
      installmentsUpdated += results.reduce((sum, r) => sum + r.count, 0);
    }

    filesCompleted += await completeSettledFiles([...affectedFileIds], now);

    if (chunk.length < chunkSize) break;
  }

  return { installmentsUpdated, filesCompleted };
};











const settledActiveFilesSql = (fileIds: string[]) => Prisma.sql`
  SELECT f.id
  FROM "ReceivableFile" f
  JOIN "InstallmentPlan" p ON p."fileId" = f.id AND p.status = 'ACTIVE'
  JOIN "Installment" i ON i."planId" = p.id
  WHERE f.id = ANY(${fileIds}::uuid[]) AND f.status = 'ACTIVE'
  GROUP BY f.id
  HAVING SUM(i.amount - i."paidAmount") = 0
`;

const completeSettledFiles = async (fileIds: string[], now: Date): Promise<number> => {
  if (fileIds.length === 0) return 0;
  const candidates = await prisma.$queryRaw<{ id: string }[]>(settledActiveFilesSql(fileIds));

  let completed = 0;
  for (const { id } of candidates) {
    completed += await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "ReceivableFile" WHERE id = ${id}::uuid FOR UPDATE`;
      const stillSettled = await tx.$queryRaw<{ id: string }[]>(settledActiveFilesSql([id]));
      if (stillSettled.length === 0) return 0;
      await tx.receivableFile.update({ where: { id }, data: { status: 'COMPLETED', closedAt: now } });
      return 1;
    });
  }
  return completed;
};

export type AgingTaskGeneratorResult = { tasksCreated: number; skippedUnassigned: number };









export const agingTaskGenerator = async (
  today: LocalDate,
  now: Date,
  buckets: readonly AgingBucketConfig[] = DEFAULT_AGING_BUCKETS,
  chunkSize: number = SWEEP_CHUNK_SIZE,
): Promise<AgingTaskGeneratorResult> => {
  let tasksCreated = 0;
  let skippedUnassigned = 0;
  let cursor: string | undefined;
  const taskDueDate = new Date(Date.UTC(today.year, today.month - 1, today.day));

  for (;;) {
    const chunk = await prisma.installment.findMany({
      where: {
        status: { in: ['OVERDUE', 'PARTIAL_OVERDUE'] },
        plan: { status: 'ACTIVE' },
        ...(cursor !== undefined ? { id: { gt: cursor } } : {}),
      },
      select: {
        id: true,
        dueDate: true,
        carriedDueDate: true,
        plan: { select: { file: { select: { id: true, customerId: true, assignedUserId: true } } } },
      },
      orderBy: { id: 'asc' },
      take: chunkSize,
    });
    const last = chunk.at(-1);
    if (!last) break;
    cursor = last.id;

    const tasks: Prisma.CollectionTaskCreateManyInput[] = [];
    for (const installment of chunk) {
      
      const days = overdueDays(toLocalDate(installment.carriedDueDate ?? installment.dueDate), today);
      const bucket = bucketFor(days, buckets);
      
      
      
      if (bucket === CURRENT_BUCKET) continue;

      const file = installment.plan.file;
      if (!file.assignedUserId) {
        
        
        
        skippedUnassigned += 1;
        continue;
      }

      tasks.push({
        customerId: file.customerId,
        fileId: file.id,
        type: 'OVERDUE_CALL',
        dueDate: taskDueDate,
        ownerId: file.assignedUserId,
        autoCreated: true,
        sourceKey: `OVERDUE:${installment.id}:${bucket}`,
      });
    }

    if (tasks.length > 0) {
      const { count } = await prisma.collectionTask.createMany({ data: tasks, skipDuplicates: true });
      tasksCreated += count;
    }

    if (chunk.length < chunkSize) break;
  }

  return { tasksCreated, skippedUnassigned };
};
