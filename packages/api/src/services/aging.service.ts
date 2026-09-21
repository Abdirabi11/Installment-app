import {
  bucketFor,
  CURRENT_BUCKET,
  DEFAULT_AGING_BUCKETS,
  deriveInstallmentStatus,
  overdueDays,
  type AgingBucketConfig,
  type LocalDate,
} from '@alacak-takip/domain';
import { Prisma } from '@prisma/client';

import { prisma } from '../db.js';
import { toLocalDate } from './localDate.util.js';
import { decimalToMinorUnits, minorUnitsToDecimal } from './money.util.js';

export type DailyStatusSweepResult = { installmentsUpdated: number; filesCompleted: number };

// §12.2 daily-status-sweep (00:05) — "roll installment statuses for the new
// date; update file statuses". No payments occur here — only `today`
// changes — so only installments still in an unpaid/partial status can
// possibly need a new status (PENDING -> DUE_TODAY -> OVERDUE,
// PARTIAL -> PARTIAL_OVERDUE). PAID/PAID_EARLY/CANCELLED never revert from
// date alone, so they're excluded from the candidate set entirely.
//
// firstAllocationDate is passed as null: deriveInstallmentStatus only
// consults it in the "fully paid" branch, and every candidate row here has
// paidAmount < amount by construction of the status filter, so the value is
// never read.
export const dailyStatusSweep = async (today: LocalDate, now: Date): Promise<DailyStatusSweepResult> => {
  return prisma.$transaction(async (tx) => {
    const candidates = await tx.installment.findMany({
      where: { status: { in: ['PENDING', 'DUE_TODAY', 'PARTIAL'] }, plan: { status: 'ACTIVE' } },
      select: {
        id: true,
        amount: true,
        paidAmount: true,
        dueDate: true,
        status: true,
        plan: { select: { fileId: true } },
      },
    });

    let installmentsUpdated = 0;
    const affectedFileIds = new Set<string>();

    for (const installment of candidates) {
      const newStatus = deriveInstallmentStatus({
        amount: decimalToMinorUnits(installment.amount),
        paidAmount: decimalToMinorUnits(installment.paidAmount),
        dueDate: toLocalDate(installment.dueDate),
        firstAllocationDate: null,
        today,
        cancelled: false,
      });

      if (newStatus !== installment.status) {
        await tx.installment.update({ where: { id: installment.id }, data: { status: newStatus } });
        installmentsUpdated += 1;
        affectedFileIds.add(installment.plan.fileId);
      }
    }

    // Balance itself never changes from a status-only roll-forward, so this
    // is a defensive consistency check (same spirit as §12.3's nightly
    // reconciliation) rather than something expected to fire in the normal
    // case — a payment reaching zero balance already transitions the file
    // to COMPLETED at posting time (recomputeInstallmentsAndFile).
    let filesCompleted = 0;
    for (const fileId of affectedFileIds) {
      const file = await tx.receivableFile.findUniqueOrThrow({ where: { id: fileId } });
      if (file.status !== 'ACTIVE') continue;

      const plan = await tx.installmentPlan.findFirst({ where: { fileId, status: 'ACTIVE' } });
      if (!plan) continue;

      const balanceAgg = await tx.installment.aggregate({
        where: { planId: plan.id },
        _sum: { amount: true, paidAmount: true },
      });
      const totalAmount = decimalToMinorUnits(balanceAgg._sum.amount ?? minorUnitsToDecimal(0n));
      const totalPaid = decimalToMinorUnits(balanceAgg._sum.paidAmount ?? minorUnitsToDecimal(0n));

      if (totalAmount - totalPaid === 0n) {
        await tx.receivableFile.update({ where: { id: fileId }, data: { status: 'COMPLETED', closedAt: now } });
        filesCompleted += 1;
      }
    }

    return { installmentsUpdated, filesCompleted };
  });
};

export type AgingTaskGeneratorResult = { tasksCreated: number; skippedUnassigned: number };

// §12.2 aging-task-generator (00:15) — "create overdue tasks for newly
// entered buckets". Idempotency is the CRITICAL requirement here: sourceKey
// is OVERDUE:<installmentId>:<bucketCode>, unique per installment+bucket
// pair, so an installment sitting in the same bucket across multiple runs
// never accumulates duplicate tasks — only crossing into a *new* bucket
// produces a new sourceKey and therefore a new task.
export const agingTaskGenerator = async (
  today: LocalDate,
  now: Date,
  buckets: readonly AgingBucketConfig[] = DEFAULT_AGING_BUCKETS,
): Promise<AgingTaskGeneratorResult> => {
  const overdueInstallments = await prisma.installment.findMany({
    where: { status: { in: ['OVERDUE', 'PARTIAL_OVERDUE'] }, plan: { status: 'ACTIVE' } },
    select: {
      id: true,
      dueDate: true,
      plan: { select: { file: { select: { id: true, customerId: true, assignedUserId: true } } } },
    },
  });

  let tasksCreated = 0;
  let skippedUnassigned = 0;
  const taskDueDate = new Date(Date.UTC(today.year, today.month - 1, today.day));

  for (const installment of overdueInstallments) {
    const days = overdueDays(toLocalDate(installment.dueDate), today);
    const bucket = bucketFor(days, buckets);
    // OVERDUE/PARTIAL_OVERDUE rows are by definition overdue, so this
    // shouldn't happen — kept as a defensive guard against a `today` that
    // predates the installment's own status, rather than assumed away.
    if (bucket === CURRENT_BUCKET) continue;

    const file = installment.plan.file;
    if (!file.assignedUserId) {
      // CollectionTask.ownerId is required. An unassigned overdue file is a
      // data-quality gap this job should surface, not paper over by
      // fabricating an owner — skip and count it.
      skippedUnassigned += 1;
      continue;
    }

    const sourceKey = `OVERDUE:${installment.id}:${bucket}`;
    try {
      await prisma.collectionTask.create({
        data: {
          customerId: file.customerId,
          fileId: file.id,
          type: 'OVERDUE_CALL',
          dueDate: taskDueDate,
          ownerId: file.assignedUserId,
          autoCreated: true,
          sourceKey,
        },
      });
      tasksCreated += 1;
    } catch (err) {
      // P2002 (unique constraint on sourceKey) means this installment
      // already has a task for this exact bucket — idempotent no-op.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        continue;
      }
      throw err;
    }
  }

  return { tasksCreated, skippedUnassigned };
};
