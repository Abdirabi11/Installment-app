import {
  bucketFor,
  CURRENT_BUCKET,
  DEFAULT_AGING_BUCKETS,
  deriveInstallmentStatus,
  overdueDays,
  type AgingBucketConfig,
  type LocalDate,
} from '@alacak-takip/domain';
import { Prisma, Role, type InstallmentStatus } from '@prisma/client';

import { prisma } from '../db.js';
import { logWithContext } from '../observability/logger.js';
import { toLocalDate } from './localDate.util.js';
import { decimalToMinorUnits } from './money.util.js';

// Both nightly jobs walk their candidate set in keyset-paginated chunks
// (ordered by id, filtered `id > last id seen` — not Prisma's `cursor`
// option, which misbehaves once the cursor row itself has left the filtered
// set, as rows the sweep just moved to OVERDUE do) rather than one unbounded
// findMany: memory stays flat however many installments exist, and each
// chunk's writes commit in their own short transaction, so no lock is held
// for the length of the whole sweep. Both jobs take the size as a parameter
// (default below) so tests can cross chunk boundaries with a few rows.
export const SWEEP_CHUNK_SIZE = 1000;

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
//
// Concurrency: a collection can post between this job reading a chunk and
// writing it. Each write is therefore a compare-and-set — updateMany
// filtered on the status the row had when read — so a row the posting path
// has meanwhile moved (e.g. PARTIAL -> PAID) is left alone rather than
// overwritten with a status derived from a stale paidAmount. The posting
// path derives status against the current date itself, so a skipped row is
// already correct. The job is a pure function of (rows, today) and safe to
// rerun or retry after a crash mid-way: finished chunks simply produce no
// transitions the second time.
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

    // Group by (from, to) transition so the whole chunk is a handful of
    // updateMany statements instead of one UPDATE per row.
    const transitions = new Map<string, { from: InstallmentStatus; to: InstallmentStatus; ids: string[] }>();
    const affectedFileIds = new Set<string>();
    for (const installment of chunk) {
      const newStatus = deriveInstallmentStatus({
        amount: decimalToMinorUnits(installment.amount),
        paidAmount: decimalToMinorUnits(installment.paidAmount),
        // §8.1: a carried remainder is overdue from the date it moved to.
        // carriedDueDate only changes when money moves (posting,
        // cancellation — both recompute it), never from the date alone.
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

// Balance itself never changes from a status-only roll-forward, so this is a
// defensive consistency check (same spirit as §12.3's nightly
// reconciliation) rather than something expected to fire in the normal case
// — a payment reaching zero balance already transitions the file to
// COMPLETED at posting time (recomputeInstallmentsAndFile).
//
// One aggregate query finds the chunk's candidates; only those (normally
// none) are then re-checked and completed, each under the same file-row
// lock the posting path takes, so a reversal landing concurrently can't
// interleave with the COMPLETED flip.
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

// tasksForBranchManager: of tasksCreated, those raised for a file without a
// Sorumlu Personel and given to its branch manager. skippedUnassigned: an
// unassigned file whose branch has no active manager either.
export type AgingTaskGeneratorResult = { tasksCreated: number; tasksForBranchManager: number; skippedUnassigned: number; skippedOpenTask: number };

// §21 "Gecikme oluştuğunda sistem otomatik görev oluşturmalıdır" — also for
// a file nobody is assigned to (client 2026-11-02): its branch's active
// branch manager owns the task; several → the first by full name (then id,
// so the choice is stable). Resolved once per branch per run.
export const firstActiveBranchManager = async (branchId: string): Promise<string | null> => {
  const manager = await prisma.user.findFirst({
    where: { isActive: true, role: Role.BRANCH_MANAGER, branchId },
    orderBy: [{ fullName: 'asc' }, { id: 'asc' }],
    select: { id: true },
  });
  return manager?.id ?? null;
};

// §21 Öncelik by how late the installment is (the §20 class it is in): the
// later, the more urgent. Legacy / unknown codes: NORMAL.
const PRIORITY_BY_CLASS: Readonly<Record<string, 'NORMAL' | 'HIGH' | 'URGENT'>> = {
  NEW_OVERDUE: 'NORMAL',
  FIRST_FOLLOW_UP: 'NORMAL',
  SECOND_FOLLOW_UP: 'HIGH',
  CRITICAL_30: 'HIGH',
  HIGH_RISK: 'URGENT',
  VERY_HIGH_RISK: 'URGENT',
  LEGAL_CANDIDATE: 'URGENT',
};

// §12.2 aging-task-generator (00:15) / §21 "Gecikme oluştuğunda sistem
// otomatik görev oluşturmalıdır" — "create overdue tasks for newly entered
// buckets". The buckets are the §20 gecikme sınıfları from Sistem Ayarları
// (the worker passes readAgingClasses()). Idempotency is the CRITICAL
// requirement here: sourceKey is OVERDUE:<installmentId>:<bucketCode>,
// unique per installment+bucket pair, so an installment sitting in the same
// bucket across multiple runs never accumulates duplicate tasks — only
// crossing into a *new* bucket produces a new sourceKey and therefore a new
// task. Each chunk is one createMany with skipDuplicates (INSERT ... ON
// CONFLICT DO NOTHING), whose count is exactly the tasks that didn't exist
// yet.
//
// And never a second OPEN task for the same installment: while the
// automatic task raised for it is still OPEN / IN_PROGRESS, a new class
// adds nothing (skippedOpenTask). Without this, editing the class ranges in
// Sistem Ayarları — or the switch from the earlier bucket codes to the §20
// classes — would hand every overdue installment a second task for the
// same lateness.
export const agingTaskGenerator = async (
  today: LocalDate,
  now: Date,
  buckets: readonly AgingBucketConfig[] = DEFAULT_AGING_BUCKETS,
  chunkSize: number = SWEEP_CHUNK_SIZE,
): Promise<AgingTaskGeneratorResult> => {
  let tasksCreated = 0;
  let tasksForBranchManager = 0;
  let skippedUnassigned = 0;
  let skippedOpenTask = 0;
  let cursor: string | undefined;
  const taskDueDate = new Date(Date.UTC(today.year, today.month - 1, today.day));
  const managerOfBranch = new Map<string, string | null>();
  const warnedFiles = new Set<string>();
  const ownerFor = async (file: { id: string; branchId: string; assignedUserId: string | null }): Promise<string | null> => {
    if (file.assignedUserId) return file.assignedUserId;
    if (!managerOfBranch.has(file.branchId)) managerOfBranch.set(file.branchId, await firstActiveBranchManager(file.branchId));
    return managerOfBranch.get(file.branchId) ?? null;
  };

  for (;;) {
    const chunk = await prisma.installment.findMany({
      where: {
        status: { in: ['OVERDUE', 'PARTIAL_OVERDUE'] },
        // ACTIVE files only: a written-off file keeps its plan as history and
        // must not get collection calls.
        plan: { status: 'ACTIVE', file: { status: 'ACTIVE' } },
        ...(cursor !== undefined ? { id: { gt: cursor } } : {}),
      },
      select: {
        id: true,
        dueDate: true,
        carriedDueDate: true,
        plan: { select: { file: { select: { id: true, customerId: true, branchId: true, assignedUserId: true } } } },
      },
      orderBy: { id: 'asc' },
      take: chunkSize,
    });
    const last = chunk.at(-1);
    if (!last) break;
    cursor = last.id;

    // Installments of this chunk that already have an open automatic task.
    const open = await prisma.collectionTask.findMany({
      where: {
        autoCreated: true,
        status: { in: ['OPEN', 'IN_PROGRESS'] },
        OR: chunk.map((i) => ({ sourceKey: { startsWith: `OVERDUE:${i.id}:` } })),
      },
      select: { sourceKey: true },
    });
    const withOpenTask = new Set(open.map((t) => t.sourceKey?.split(':')[1]));

    const tasks: Prisma.CollectionTaskCreateManyInput[] = [];
    const managerTasks: Prisma.CollectionTaskCreateManyInput[] = [];
    for (const installment of chunk) {
      // §8.1: days late counted from the date the remainder is owed on.
      const days = overdueDays(toLocalDate(installment.carriedDueDate ?? installment.dueDate), today);
      const bucket = bucketFor(days, buckets);
      // OVERDUE/PARTIAL_OVERDUE rows are by definition overdue, so this
      // shouldn't happen — kept as a defensive guard against a `today` that
      // predates the installment's own status, rather than assumed away.
      if (bucket === CURRENT_BUCKET) continue;

      if (withOpenTask.has(installment.id)) {
        skippedOpenTask += 1;
        continue;
      }

      const file = installment.plan.file;
      const ownerId = await ownerFor(file);
      if (ownerId === null) {
        // No Sorumlu Personel and no active branch manager to fall back on:
        // CollectionTask.ownerId is required, and inventing an owner outside
        // the branch would hide the gap. Skip, count, and say which file.
        skippedUnassigned += 1;
        if (!warnedFiles.has(file.id)) {
          warnedFiles.add(file.id);
          logWithContext('warn', 'aging task skipped: file has no assignee and its branch no active manager', { fileId: file.id, branchId: file.branchId });
        }
        continue;
      }

      (file.assignedUserId ? tasks : managerTasks).push({
        customerId: file.customerId,
        fileId: file.id,
        type: 'OVERDUE_CALL',
        dueDate: taskDueDate,
        ownerId,
        priority: PRIORITY_BY_CLASS[bucket] ?? 'NORMAL',
        autoCreated: true,
        sourceKey: `OVERDUE:${installment.id}:${bucket}`,
      });
    }

    if (tasks.length > 0) {
      const { count } = await prisma.collectionTask.createMany({ data: tasks, skipDuplicates: true });
      tasksCreated += count;
    }
    if (managerTasks.length > 0) {
      const { count } = await prisma.collectionTask.createMany({ data: managerTasks, skipDuplicates: true });
      tasksCreated += count;
      tasksForBranchManager += count;
    }

    if (chunk.length < chunkSize) break;
  }

  return { tasksCreated, tasksForBranchManager, skippedUnassigned, skippedOpenTask };
};
