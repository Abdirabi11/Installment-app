import { Prisma } from '@prisma/client';
import { z } from 'zod';

import { prisma } from '../db.js';
import { logWithContext } from '../observability/logger.js';
import { decimalToMinorUnits } from './money.util.js';

// §12.3 — "the single most important job. Independently recomputes from
// immutable source data and compares against every cache. Any mismatch: do
// not auto-repair. Write a ReconciliationFinding ... and alert immediately."
//
// This sprint implements the 5 checks the sprint brief calls out explicitly
// (a subset of §12.3's fuller list — it also names "cancelled collections
// net to zero", "exactly one ACTIVE plan per file", and "installment status
// matches the derivation function", which are not part of this pass).
const decimalLikeSchema = z
  .custom<Prisma.Decimal | string | number>(
    (val) => val instanceof Prisma.Decimal || typeof val === 'string' || typeof val === 'number',
    { message: 'Expected a Decimal-like value' },
  )
  .transform((val) => new Prisma.Decimal(String(val)));

export type CheckName =
  | 'INSTALLMENT_PAID_AMOUNT'
  | 'COLLECTION_ALLOCATION_SUM'
  | 'FILE_LEDGER_BALANCE'
  | 'PLAN_INV1'
  | 'ADVANCE_USED_AMOUNT';

const minor = (d: Prisma.Decimal): bigint => decimalToMinorUnits(d);

// Never auto-repairs. Persists the evidence (so an investigator has
// something to look at tomorrow) and logs at 'fatal' — the highest Pino
// severity, standing in for the "CRITICAL alert" §12.3 calls for immediately.
const recordFinding = async (
  checkName: CheckName,
  entityType: string,
  entityId: string,
  expected: bigint,
  actual: bigint,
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

// ══════════ Check 1: Installment.paidAmount cache vs Σ CollectionAllocation
// (both original and reversal rows — a reversal is the negated original, so
// summing all of them nets to the true paid amount) — §12.3's own SQL
// sample, restated in Prisma's raw-SQL form. ══════════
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

// ══════════ Check 2: Collection.amount vs Σ its (non-reversal) allocations
// — INV-2. Cancelled collections are excluded: a cancelled collection's
// "true" allocated amount is zero (original + reversal net out), not its
// original amount field, so comparing them here would be a false positive
// on every single cancellation rather than a real mismatch. ══════════
const collectionRowSchema = z.object({ id: z.string().uuid(), amount: decimalLikeSchema, allocated: decimalLikeSchema });

export const checkCollectionAllocationSum = async (): Promise<number> => {
  const rows = z.array(collectionRowSchema).parse(await prisma.$queryRaw`
    SELECT c.id, c.amount, COALESCE(SUM(ca.amount), 0) AS allocated
    FROM "Collection" c
    LEFT JOIN "CollectionAllocation" ca ON ca."collectionId" = c.id AND ca."isReversal" = false
    WHERE c."cancelledAt" IS NULL
    GROUP BY c.id, c.amount
    HAVING c.amount <> COALESCE(SUM(ca.amount), 0)
  `);

  for (const row of rows) {
    await recordFinding('COLLECTION_ALLOCATION_SUM', 'Collection', row.id, minor(row.amount), minor(row.allocated));
  }
  return rows.length;
};

// ══════════ Check 3: the file's derived open balance (from Installment,
// independent of the ledger) vs the ledger's own debits-minus-credits for
// that file. The ledger currently has no DEBT entry type in use anywhere in
// the codebase (the file's own totalAmount is the only record of the
// original debt) — LedgerEntry only records cash-side movements. So the
// ledger-derived balance is `totalAmount - (Σcredit - Σdebit)`, scoped to
// entry types that actually move THIS file's balance. ADVANCE_IN is
// deliberately excluded: it records a customer's banked credit (which may
// later be applied to a *different* file), not a reduction of the balance
// on the file the overpayment happened to occur on — including it here
// would flag a false mismatch on every remainder-to-advance disposition. ══════════
const CREDIT_ENTRY_TYPES = Prisma.sql`'COLLECTION', 'ADVANCE_APPLIED', 'WRITE_OFF', 'DISCOUNT'`;
const DEBIT_ENTRY_TYPES = Prisma.sql`'REFUND', 'REVERSAL'`;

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
        SUM(le.credit) FILTER (WHERE le."entryType" IN (${CREDIT_ENTRY_TYPES})) AS credit,
        SUM(le.debit) FILTER (WHERE le."entryType" IN (${DEBIT_ENTRY_TYPES})) AS debit
      FROM "LedgerEntry" le
      WHERE le."fileId" IS NOT NULL
      GROUP BY le."fileId"
    )
    SELECT
      f.id AS "fileId",
      COALESCE(ib.balance, 0) AS "derivedBalance",
      f."totalAmount" - (COALESCE(lm.credit, 0) - COALESCE(lm.debit, 0)) AS "ledgerBalance"
    FROM "ReceivableFile" f
    JOIN installment_balance ib ON ib."fileId" = f.id
    LEFT JOIN ledger_movement lm ON lm."fileId" = f.id
    WHERE f.status = 'ACTIVE'
      AND COALESCE(ib.balance, 0) <> f."totalAmount" - (COALESCE(lm.credit, 0) - COALESCE(lm.debit, 0))
  `);

  for (const row of rows) {
    await recordFinding('FILE_LEDGER_BALANCE', 'ReceivableFile', row.fileId, minor(row.derivedBalance), minor(row.ledgerBalance));
  }
  return rows.length;
};

// ══════════ Check 4 (INV-1): every ACTIVE plan — downPayment + Σ
// installments === file.totalAmount, exact integer equality. ══════════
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

// ══════════ Check 5: CustomerAdvance.usedAmount must never exceed amount. ══════════
const advanceRowSchema = z.object({ id: z.string().uuid(), amount: decimalLikeSchema, usedAmount: decimalLikeSchema });

export const checkAdvanceUsedAmount = async (): Promise<number> => {
  const rows = z.array(advanceRowSchema).parse(await prisma.$queryRaw`
    SELECT id, amount, "usedAmount"
    FROM "CustomerAdvance"
    WHERE "usedAmount" > amount
  `);

  for (const row of rows) {
    await recordFinding('ADVANCE_USED_AMOUNT', 'CustomerAdvance', row.id, minor(row.amount), minor(row.usedAmount));
  }
  return rows.length;
};

export type NightlyReconciliationResult = {
  totalMismatches: number;
  byCheck: Record<CheckName, number>;
};

// §12.2's `nightly-reconciliation` (02:00) job body. Every check runs
// regardless of whether an earlier one found mismatches — a bad
// Installment cache shouldn't hide an unrelated CustomerAdvance overuse.
export const runNightlyReconciliation = async (): Promise<NightlyReconciliationResult> => {
  const byCheck: Record<CheckName, number> = {
    INSTALLMENT_PAID_AMOUNT: await checkInstallmentPaidAmount(),
    COLLECTION_ALLOCATION_SUM: await checkCollectionAllocationSum(),
    FILE_LEDGER_BALANCE: await checkFileLedgerBalance(),
    PLAN_INV1: await checkPlanInv1(),
    ADVANCE_USED_AMOUNT: await checkAdvanceUsedAmount(),
  };
  const totalMismatches = Object.values(byCheck).reduce((sum, n) => sum + n, 0);

  logWithContext(totalMismatches > 0 ? 'fatal' : 'info', 'nightly reconciliation complete', {
    totalMismatches,
    ...byCheck,
  });

  return { totalMismatches, byCheck };
};
