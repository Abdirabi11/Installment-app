import { carryForward, deriveInstallmentStatus, type LocalDate } from '@alacak-takip/domain';
import { RECONCILIATION_CHECK_NAMES, type ReconciliationCheckName } from '@alacak-takip/shared';
import { Prisma } from '@prisma/client';
import { z } from 'zod';

import { prisma } from '../db.js';
import { logWithContext } from '../observability/logger.js';
import { reconciliationLastRunTimestamp, reconciliationMismatchesTotal } from '../observability/metrics.js';
import { istanbulDate, localDateToJsDate, toLocalDate } from './localDate.util.js';
import { decimalToMinorUnits } from './money.util.js';








const decimalLikeSchema = z
  .custom<Prisma.Decimal | string | number>(
    (val) => val instanceof Prisma.Decimal || typeof val === 'string' || typeof val === 'number',
    { message: 'Expected a Decimal-like value' },
  )
  .transform((val) => new Prisma.Decimal(String(val)));


export type CheckName = ReconciliationCheckName;
const CHECK_NAMES: readonly CheckName[] = RECONCILIATION_CHECK_NAMES;

const minor = (d: Prisma.Decimal): bigint => decimalToMinorUnits(d);




const recordFinding = async (
  checkName: CheckName,
  entityType: string,
  entityId: string,
  expected: bigint | string,
  actual: bigint | string,
  note?: string,
): Promise<void> => {
  await prisma.reconciliationFinding.create({
    data: {
      checkName,
      entityType,
      entityId,
      expected: expected.toString(),
      actual: actual.toString(),
      ...(note !== undefined ? { note } : {}),
    },
  });
  logWithContext('fatal', `RECONCILIATION MISMATCH [${checkName}]`, {
    severity: 'CRITICAL',
    entityType,
    entityId,
    expected: expected.toString(),
    actual: actual.toString(),
    ...(note !== undefined ? { note } : {}),
  });
};





const installmentRowSchema = z.object({ id: z.string().uuid(), cached: decimalLikeSchema, actual: decimalLikeSchema });

export const checkInstallmentPaidAmount = async (): Promise<number> => {
  const rows = z.array(installmentRowSchema).parse(await prisma.$queryRaw`
    SELECT i.id, i."paidAmount" AS cached, COALESCE(SUM(ca.amount), 0) AS actual
    FROM "Installment" i
    LEFT JOIN "CollectionAllocation" ca ON ca."installmentId" = i.id
    GROUP BY i.id, i."paidAmount"
    HAVING i."paidAmount" <> COALESCE(SUM(ca.amount), 0)
  `);

  for (const row of rows) {
    await recordFinding('INSTALLMENT_PAID_AMOUNT', 'Installment', row.id, minor(row.cached), minor(row.actual));
  }
  return rows.length;
};




















const collectionRowSchema = z.object({ id: z.string().uuid(), amount: decimalLikeSchema, allocated: decimalLikeSchema });

export const checkCollectionAllocationSum = async (): Promise<number> => {
  const rows = z.array(collectionRowSchema).parse(await prisma.$queryRaw`
    SELECT c.id,
      CASE WHEN c."isDownPayment" THEN 0 ELSE c.amount END AS amount,
      COALESCE(al.total, 0) + COALESCE(adv.total, 0) AS allocated
    FROM "Collection" c
    LEFT JOIN (
      SELECT "collectionId", SUM(amount) AS total
      FROM "CollectionAllocation" WHERE "isReversal" = false
      GROUP BY "collectionId"
    ) al ON al."collectionId" = c.id
    LEFT JOIN (
      SELECT "sourceCollectionId", SUM(amount) AS total
      FROM "CustomerAdvance" WHERE "sourceCollectionId" IS NOT NULL
      GROUP BY "sourceCollectionId"
    ) adv ON adv."sourceCollectionId" = c.id
    WHERE c."cancelledAt" IS NULL
      AND CASE WHEN c."isDownPayment" THEN 0 ELSE c.amount END <> COALESCE(al.total, 0) + COALESCE(adv.total, 0)
  `);

  for (const row of rows) {
    await recordFinding('COLLECTION_ALLOCATION_SUM', 'Collection', row.id, minor(row.amount), minor(row.allocated));
  }
  return rows.length;
};















const CREDIT_ENTRY_TYPES = Prisma.sql`'COLLECTION', 'ADVANCE_APPLIED', 'WRITE_OFF', 'DISCOUNT'`;

const fileBalanceRowSchema = z.object({
  fileId: z.string().uuid(),
  derivedBalance: decimalLikeSchema,
  ledgerBalance: decimalLikeSchema,
});

export const checkFileLedgerBalance = async (): Promise<number> => {
  const rows = z.array(fileBalanceRowSchema).parse(await prisma.$queryRaw`
    WITH installment_balance AS (
      SELECT p."fileId" AS "fileId", SUM(i.amount - i."paidAmount") AS balance
      FROM "InstallmentPlan" p
      JOIN "Installment" i ON i."planId" = p.id
      WHERE p.status = 'ACTIVE'
      GROUP BY p."fileId"
    ),
    ledger_movement AS (
      SELECT le."fileId" AS "fileId",
        SUM(le.debit) FILTER (WHERE le."entryType" = 'DEBT') AS debt,
        SUM(le.credit) FILTER (WHERE le."entryType" IN (${CREDIT_ENTRY_TYPES})) AS credit,
        SUM(le.debit) FILTER (
          WHERE le."entryType" = 'REVERSAL' AND reversed."entryType" IN (${CREDIT_ENTRY_TYPES})
        ) AS debit
      FROM "LedgerEntry" le
      LEFT JOIN "LedgerEntry" reversed ON reversed.id = le."reversesId"
      WHERE le."fileId" IS NOT NULL
      GROUP BY le."fileId"
    )
    SELECT
      f.id AS "fileId",
      COALESCE(ib.balance, 0) AS "derivedBalance",
      COALESCE(lm.debt, 0) - (COALESCE(lm.credit, 0) - COALESCE(lm.debit, 0)) AS "ledgerBalance"
    FROM "ReceivableFile" f
    JOIN installment_balance ib ON ib."fileId" = f.id
    LEFT JOIN ledger_movement lm ON lm."fileId" = f.id
    WHERE f.status = 'ACTIVE'
      AND COALESCE(ib.balance, 0) <> COALESCE(lm.debt, 0) - (COALESCE(lm.credit, 0) - COALESCE(lm.debit, 0))
  `);

  for (const row of rows) {
    await recordFinding('FILE_LEDGER_BALANCE', 'ReceivableFile', row.fileId, minor(row.derivedBalance), minor(row.ledgerBalance));
  }
  return rows.length;
};



const planRowSchema = z.object({
  planId: z.string().uuid(),
  fileId: z.string().uuid(),
  totalAmount: decimalLikeSchema,
  downPayment: decimalLikeSchema,
  installmentSum: decimalLikeSchema,
});

export const checkPlanInv1 = async (): Promise<number> => {
  const rows = z.array(planRowSchema).parse(await prisma.$queryRaw`
    SELECT
      p.id AS "planId",
      f.id AS "fileId",
      f."totalAmount",
      f."downPayment",
      COALESCE(SUM(i.amount), 0) AS "installmentSum"
    FROM "InstallmentPlan" p
    JOIN "ReceivableFile" f ON f.id = p."fileId"
    LEFT JOIN "Installment" i ON i."planId" = p.id
    WHERE p.status = 'ACTIVE'
    GROUP BY p.id, f.id, f."totalAmount", f."downPayment"
    HAVING f."downPayment" + COALESCE(SUM(i.amount), 0) <> f."totalAmount"
  `);

  for (const row of rows) {
    await recordFinding(
      'PLAN_INV1',
      'InstallmentPlan',
      row.planId,
      minor(row.totalAmount),
      minor(row.downPayment) + minor(row.installmentSum),
      `fileId=${row.fileId}`,
    );
  }
  return rows.length;
};




const advanceRowSchema = z.object({ id: z.string().uuid(), amount: decimalLikeSchema, usedAmount: decimalLikeSchema });

export const checkAdvanceUsedAmount = async (): Promise<number> => {
  const rows = z.array(advanceRowSchema).parse(await prisma.$queryRaw`
    SELECT id, amount, "usedAmount"
    FROM "CustomerAdvance"
    WHERE "usedAmount" > amount OR ("voidedAt" IS NOT NULL AND "usedAmount" > 0)
  `);

  for (const row of rows) {
    await recordFinding('ADVANCE_USED_AMOUNT', 'CustomerAdvance', row.id, minor(row.amount), minor(row.usedAmount));
  }
  return rows.length;
};













const planCountRowSchema = z.object({ fileId: z.string().uuid(), fileStatus: z.string(), activePlans: z.number().int() });

export const checkActivePlanCount = async (): Promise<number> => {
  const rows = z.array(planCountRowSchema).parse(await prisma.$queryRaw`
    SELECT f.id AS "fileId", f.status::text AS "fileStatus",
      (COUNT(p.id) FILTER (WHERE p.status = 'ACTIVE'))::int AS "activePlans"
    FROM "ReceivableFile" f
    LEFT JOIN "InstallmentPlan" p ON p."fileId" = f.id
    GROUP BY f.id, f.status
    HAVING (f.status = 'ACTIVE' AND COUNT(p.id) FILTER (WHERE p.status = 'ACTIVE') <> 1)
        OR (f.status = 'DRAFT' AND COUNT(p.id) FILTER (WHERE p.status = 'ACTIVE') <> 0)
        OR COUNT(p.id) FILTER (WHERE p.status = 'ACTIVE') > 1
  `);

  for (const row of rows) {
    const expected = row.fileStatus === 'ACTIVE' ? 1n : row.fileStatus === 'DRAFT' ? 0n : 1n;
    await recordFinding('ACTIVE_PLAN_COUNT', 'ReceivableFile', row.fileId, expected, BigInt(row.activePlans), `fileStatus=${row.fileStatus}`);
  }
  return rows.length;
};
























const STATUS_PLAN_BATCH_SIZE = 200;

const isoDay = (d: Date | null): string => (d === null ? 'none' : d.toISOString().slice(0, 10));

export const checkInstallmentStatus = async (today: LocalDate): Promise<number> => {
  let mismatches = 0;
  let cursor: string | undefined;

  for (;;) {
    const plans = await prisma.installmentPlan.findMany({
      where: { status: 'ACTIVE', ...(cursor !== undefined ? { id: { gt: cursor } } : {}) },
      select: {
        id: true,
        installments: { select: { id: true, seq: true, amount: true, paidAmount: true, dueDate: true, carriedDueDate: true, status: true } },
      },
      orderBy: { id: 'asc' },
      take: STATUS_PLAN_BATCH_SIZE,
    });
    const lastPlan = plans.at(-1);
    if (!lastPlan) {
      return mismatches;
    }
    cursor = lastPlan.id;

    const installmentIds = plans.flatMap((p) => p.installments.map((i) => i.id));
    const allocations = await prisma.collectionAllocation.findMany({
      where: { installmentId: { in: installmentIds }, isReversal: false, collection: { cancelledAt: null } },
      select: { installmentId: true, collection: { select: { paidAt: true } } },
    });
    const firstPaidAt = new Map<string, Date>();
    for (const a of allocations) {
      const seen = firstPaidAt.get(a.installmentId);
      if (!seen || a.collection.paidAt < seen) {
        firstPaidAt.set(a.installmentId, a.collection.paidAt);
      }
    }

    for (const plan of plans) {
      const carry = carryForward(
        plan.installments.map((i) => ({
          id: i.id,
          seq: i.seq,
          dueDate: toLocalDate(i.dueDate),
          amount: minor(i.amount),
          paidAmount: minor(i.paidAmount),
          cancelled: i.status === 'CANCELLED',
        })),
      );

      for (const installment of plan.installments) {
        const entry = carry.get(installment.id);
        const carriedDueDate = entry?.carriedToId ? localDateToJsDate(entry.effectiveDueDate) : null;
        const first = firstPaidAt.get(installment.id);
        const derived = deriveInstallmentStatus({
          amount: minor(installment.amount),
          paidAmount: minor(installment.paidAmount),
          dueDate: entry?.effectiveDueDate ?? toLocalDate(installment.dueDate),
          firstAllocationDate: first ? toLocalDate(first) : null,
          today,
          cancelled: installment.status === 'CANCELLED',
        });
        const statusWrong = derived !== installment.status;
        const carryWrong = isoDay(carriedDueDate) !== isoDay(installment.carriedDueDate);
        if (!statusWrong && !carryWrong) {
          continue;
        }

        mismatches += 1;
        const repaired = await prisma.installment.updateMany({
          where: {
            id: installment.id,
            status: installment.status,
            paidAmount: installment.paidAmount,
            carriedDueDate: installment.carriedDueDate,
          },
          data: { status: derived, carriedDueDate },
        });
        const note = repaired.count === 1 ? 'status recomputed (§12.3)' : 'not repaired: row changed concurrently';
        await recordFinding(
          'INSTALLMENT_STATUS',
          'Installment',
          installment.id,
          carryWrong ? `${derived} carriedDueDate=${isoDay(carriedDueDate)}` : derived,
          carryWrong ? `${installment.status} carriedDueDate=${isoDay(installment.carriedDueDate)}` : installment.status,
          note,
        );
      }
    }

    if (plans.length < STATUS_PLAN_BATCH_SIZE) {
      return mismatches;
    }
  }
};

export type NightlyReconciliationResult = {
  totalMismatches: number;
  byCheck: Record<CheckName, number>;
};





export const runNightlyReconciliation = async (now: Date): Promise<NightlyReconciliationResult> => {
  const byCheck: Record<CheckName, number> = {
    INSTALLMENT_PAID_AMOUNT: await checkInstallmentPaidAmount(),
    COLLECTION_ALLOCATION_SUM: await checkCollectionAllocationSum(),
    FILE_LEDGER_BALANCE: await checkFileLedgerBalance(),
    PLAN_INV1: await checkPlanInv1(),
    ADVANCE_USED_AMOUNT: await checkAdvanceUsedAmount(),
    ACTIVE_PLAN_COUNT: await checkActivePlanCount(),
    INSTALLMENT_STATUS: await checkInstallmentStatus(istanbulDate(now)),
  };
  const totalMismatches = Object.values(byCheck).reduce((sum, n) => sum + n, 0);

  
  
  for (const check of CHECK_NAMES) {
    reconciliationMismatchesTotal.inc({ check }, byCheck[check]);
  }
  reconciliationLastRunTimestamp.set(Math.floor(now.getTime() / 1000));

  if (totalMismatches > 0) {
    
    
    
    
    logWithContext('fatal', `RECONCILIATION ALERT: ${totalMismatches} mismatch(es) found`, {
      alert: 'RECONCILIATION_MISMATCH',
      severity: 'CRITICAL',
      totalMismatches,
      checksFailing: CHECK_NAMES.filter((c) => byCheck[c] > 0),
      byCheck,
    });
  } else {
    logWithContext('info', 'nightly reconciliation complete: no mismatches', { totalMismatches, byCheck });
  }

  return { totalMismatches, byCheck };
};
