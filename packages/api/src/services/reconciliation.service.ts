import { carryForward, deriveInstallmentStatus, type LocalDate } from '@alacak-takip/domain';
import { RECONCILIATION_CHECK_NAMES, type ReconciliationCheckName } from '@alacak-takip/shared';
import { Prisma } from '@prisma/client';
import { z } from 'zod';

import { prisma } from '../db.js';
import { logWithContext } from '../observability/logger.js';
import { reconciliationLastRunTimestamp, reconciliationMismatchesTotal } from '../observability/metrics.js';
import { istanbulDate, localDateToJsDate, toLocalDate } from './localDate.util.js';
import { decimalToMinorUnits } from './money.util.js';

// §12.3 — "the single most important job. Independently recomputes from
// immutable source data and compares against every cache. Any mismatch: do
// not auto-repair. Write a ReconciliationFinding ... and alert immediately."
//
// The seven §12.3 checks, check 8 (a written-off file owes nothing) and
// checks 9–11 for plan versions and change requests (client, 2026-11-01).
// ("Cancelled collections net to zero" is covered by
// check 1: an installment's cache is compared against the sum of *all* its
// allocation rows, originals and reversals alike.)
const decimalLikeSchema = z
  .custom<Prisma.Decimal | string | number>(
    (val) => val instanceof Prisma.Decimal || typeof val === 'string' || typeof val === 'number',
    { message: 'Expected a Decimal-like value' },
  )
  .transform((val) => new Prisma.Decimal(String(val)));

// The vocabulary is shared: Adli Muhasebe (§12.4) parses findings by it.
export type CheckName = ReconciliationCheckName;
const CHECK_NAMES: readonly CheckName[] = RECONCILIATION_CHECK_NAMES;

const minor = (d: Prisma.Decimal): bigint => decimalToMinorUnits(d);

// Never auto-repairs. Persists the evidence (so an investigator has
// something to look at tomorrow) and logs at 'fatal' — the highest Pino
// severity, standing in for the "CRITICAL alert" §12.3 calls for immediately.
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
// on every single cancellation rather than a real mismatch.
//
// Overpayments (INV-7): the remainder is not allocated — it is banked as a
// CustomerAdvance whose sourceCollectionId is this collection (ADVANCE and
// REFUND dispositions bank it outright; OFFSET banks it and then applies it
// to another file). So INV-2 reads: amount = Σ allocations + Σ advances banked
// from it (§9 ledger conventions).
//
// Down payments (isDownPayment) are real collections that by design have NO
// allocations: installments only cover totalAmount - downPayment (INV-1), so
// there is nothing for a down payment to be allocated to. Comparing their
// amount against Σ allocations flagged every file with a down payment, every
// night. They are not skipped outright, though: their expected allocation is
// zero, so a down payment that somehow *did* get allocation rows — money
// counted twice against the installments — is still caught. ══════════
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

// ══════════ Check 3: the file's derived open balance (from Installment,
// independent of the ledger) vs the ledger's own debits-minus-credits for
// that file (§12.3). Plan activation writes the file's DEBT line (the whole
// totalAmount), so the ledger alone says what a file owes:
// `ΣDEBT − (Σcredit − Σreversal-debit)`, scoped to entry types that
// actually move THIS file's balance (§5 conventions):
//   debits  — DEBT; and a REVERSAL, but only of one of the credits below;
//   credits — COLLECTION (the allocated share of a payment), ADVANCE_APPLIED
//             credit legs, WRITE_OFF, DISCOUNT.
// A missing or wrong DEBT line therefore shows up here as a mismatch.
// Customer-level entries are excluded even when they carry a fileId for
// traceability: ADVANCE_IN (banked credit), the ADVANCE_APPLIED debit leg
// (credit only is summed for that type), REFUND (paid out of the advance
// pool, not the file's debt), and a REVERSAL of an ADVANCE_IN. ══════════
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

// ══════════ Check 4 (INV-1, generalised for plan versions): for every
// ACTIVE plan, exact integer equality of
//   downPayment + Σ paid on the file's SUPERSEDED versions
//     + Σ active installment amounts + Σ debt reductions + Σ write-offs
//     = totalAmount.
// A vade change, a reduction or a write-off supersedes the plan in force
// and starts a version holding only the open remainders (INV-6, §24): what
// was paid stays on the old version, what was reduced or written off is
// recorded in DebtAdjustment. A collection reversal (cancelling a payment
// that reached a superseded version) moves the amount from "paid on a
// superseded version" back to the active one. With a single plan the extra
// terms are zero and this is the original INV-1. Every term is read from
// source rows; totalAmount itself never changes. ══════════
const planRowSchema = z.object({
  planId: z.string().uuid(),
  fileId: z.string().uuid(),
  totalAmount: decimalLikeSchema,
  downPayment: decimalLikeSchema,
  installmentSum: decimalLikeSchema,
});

export const checkPlanInv1 = async (): Promise<number> => {
  const rows = z.array(planRowSchema).parse(await prisma.$queryRaw`
    WITH active AS (
      SELECT p.id AS "planId", p."fileId", COALESCE(SUM(i.amount), 0) AS amount
      FROM "InstallmentPlan" p
      LEFT JOIN "Installment" i ON i."planId" = p.id
      WHERE p.status = 'ACTIVE'
      GROUP BY p.id, p."fileId"
    ),
    superseded AS (
      SELECT p."fileId", COALESCE(SUM(i."paidAmount"), 0) AS paid
      FROM "InstallmentPlan" p
      JOIN "Installment" i ON i."planId" = p.id
      WHERE p.status = 'SUPERSEDED'
      GROUP BY p."fileId"
    ),
    reductions AS (
      SELECT "fileId", SUM(amount) AS amount
      FROM "DebtAdjustment"
      WHERE kind IN ('REDUCTION', 'WRITE_OFF')
      GROUP BY "fileId"
    )
    SELECT
      a."planId",
      f.id AS "fileId",
      f."totalAmount",
      f."downPayment",
      a.amount + COALESCE(s.paid, 0) + COALESCE(r.amount, 0) AS "installmentSum"
    FROM active a
    JOIN "ReceivableFile" f ON f.id = a."fileId"
    LEFT JOIN superseded s ON s."fileId" = f.id
    LEFT JOIN reductions r ON r."fileId" = f.id
    WHERE f."downPayment" + a.amount + COALESCE(s.paid, 0) + COALESCE(r.amount, 0) <> f."totalAmount"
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

// ══════════ Check 8: a WRITTEN_OFF file has open balance 0 — on both
// sides. The write-off credits the whole open balance (WRITE_OFF, sourced
// from a DebtAdjustment) and creates an empty plan version in the
// transaction that flips the file, so afterwards
//   - the ledger: ΣDEBT − (credits − reversals of credits) = 0 (same §5
//     conventions as check 3, which only covers ACTIVE files), and
//   - the installments: Σ (amount − paid) on the ACTIVE plan = 0.
// actual reads "ledger=… installments=…". ══════════
const writtenOffRowSchema = z.object({ fileId: z.string().uuid(), ledgerBalance: decimalLikeSchema, openBalance: decimalLikeSchema });

export const checkWrittenOffBalance = async (): Promise<number> => {
  const rows = z.array(writtenOffRowSchema).parse(await prisma.$queryRaw`
    WITH ledger_movement AS (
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
    ),
    open_balance AS (
      SELECT p."fileId", SUM(i.amount - i."paidAmount") AS balance
      FROM "InstallmentPlan" p
      JOIN "Installment" i ON i."planId" = p.id AND i.status <> 'CANCELLED'
      WHERE p.status = 'ACTIVE'
      GROUP BY p."fileId"
    )
    SELECT f.id AS "fileId",
      COALESCE(lm.debt, 0) - (COALESCE(lm.credit, 0) - COALESCE(lm.debit, 0)) AS "ledgerBalance",
      COALESCE(ob.balance, 0) AS "openBalance"
    FROM "ReceivableFile" f
    LEFT JOIN ledger_movement lm ON lm."fileId" = f.id
    LEFT JOIN open_balance ob ON ob."fileId" = f.id
    WHERE f.status = 'WRITTEN_OFF'
      AND (COALESCE(lm.debt, 0) - (COALESCE(lm.credit, 0) - COALESCE(lm.debit, 0)) <> 0 OR COALESCE(ob.balance, 0) <> 0)
  `);

  for (const row of rows) {
    await recordFinding('WRITTEN_OFF_BALANCE', 'ReceivableFile', row.fileId, 0n, `ledger=${minor(row.ledgerBalance)} installments=${minor(row.openBalance)}`);
  }
  return rows.length;
};

// ══════════ Check 9 (INV-6): every SUPERSEDED plan has exactly one
// successor — the version that names it in supersedesId. supersedesId is
// unique, so "more than one" cannot happen; a superseded plan with none is
// a broken chain (history the file can no longer explain). ══════════
const planIdRowSchema = z.object({ planId: z.string().uuid(), fileId: z.string().uuid(), successors: z.number().int() });

export const checkSupersededPlanSuccessor = async (): Promise<number> => {
  const rows = z.array(planIdRowSchema).parse(await prisma.$queryRaw`
    SELECT p.id AS "planId", p."fileId", (COUNT(n.id))::int AS successors
    FROM "InstallmentPlan" p
    LEFT JOIN "InstallmentPlan" n ON n."supersedesId" = p.id
    WHERE p.status = 'SUPERSEDED'
    GROUP BY p.id, p."fileId"
    HAVING COUNT(n.id) <> 1
  `);
  for (const row of rows) {
    await recordFinding('SUPERSEDED_PLAN_SUCCESSOR', 'InstallmentPlan', row.planId, 1n, BigInt(row.successors), `fileId=${row.fileId}`);
  }
  return rows.length;
};

// ══════════ Check 10: every APPROVED change request has its result — a
// resultPlanId naming a plan version of the same file that was created by
// this request (changeRequestId) with the matching changeKind. ══════════
const requestRowSchema = z.object({ requestId: z.string().uuid(), kind: z.string(), resultPlanId: z.string().uuid().nullable(), problem: z.string() });

export const checkApprovedRequestResult = async (): Promise<number> => {
  const rows = z.array(requestRowSchema).parse(await prisma.$queryRaw`
    SELECT r.id AS "requestId", r.kind::text AS kind, r."resultPlanId",
      CASE
        WHEN r."resultPlanId" IS NULL THEN 'no resultPlanId'
        WHEN p.id IS NULL THEN 'result plan missing'
        WHEN p."fileId" <> r."fileId" THEN 'result plan belongs to another file'
        WHEN p."changeRequestId" IS DISTINCT FROM r.id THEN 'result plan does not name this request'
        ELSE 'changeKind ' || p."changeKind"::text
      END AS problem
    FROM "ChangeRequest" r
    LEFT JOIN "InstallmentPlan" p ON p.id = r."resultPlanId"
    WHERE r.status = 'APPROVED'
      AND (
        r."resultPlanId" IS NULL OR p.id IS NULL OR p."fileId" <> r."fileId"
        OR p."changeRequestId" IS DISTINCT FROM r.id
        OR p."changeKind"::text <> r.kind::text
      )
  `);
  for (const row of rows) {
    await recordFinding('APPROVED_REQUEST_RESULT', 'ChangeRequest', row.requestId, `plan version (${row.kind})`, row.resultPlanId ?? 'none', row.problem);
  }
  return rows.length;
};

// ══════════ Check 11: no file has more than one PENDING change request
// (the partial unique index ChangeRequest_one_pending_per_file enforces it;
// this catches the index ever being dropped). ══════════
const pendingRowSchema = z.object({ fileId: z.string().uuid(), pending: z.number().int() });

export const checkSinglePendingRequest = async (): Promise<number> => {
  const rows = z.array(pendingRowSchema).parse(await prisma.$queryRaw`
    SELECT "fileId", (COUNT(*))::int AS pending
    FROM "ChangeRequest"
    WHERE status = 'PENDING'
    GROUP BY "fileId"
    HAVING COUNT(*) > 1
  `);
  for (const row of rows) {
    await recordFinding('SINGLE_PENDING_REQUEST', 'ReceivableFile', row.fileId, 1n, BigInt(row.pending));
  }
  return rows.length;
};

// ══════════ Check 5: CustomerAdvance.usedAmount must never exceed amount,
// and a voided advance must never have been used (only an untouched advance
// can be voided — §9). ══════════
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

// ══════════ Check 6 (INV-5): active-plan count per file ══════════
// The partial unique index already makes a second ACTIVE plan impossible, so
// in practice this catches the other half of "exactly one":
//   - an ACTIVE file with no ACTIVE plan (activation half-applied, or a plan
//     moved out of ACTIVE without its file following) — nothing can be
//     posted against it;
//   - a DRAFT file that already has an ACTIVE plan (activation flips both in
//     one transaction, so this is never a legitimate in-between state);
//   - more than one on any file, should the index ever be dropped.
// COMPLETED / WRITTEN_OFF / CANCELLED files may keep their last plan ACTIVE
// (no plan transition is required when a file closes), so only the upper
// bound applies to them.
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

// ══════════ Check 7: Installment.status vs deriveInstallmentStatus ══════════
// The status column is a cache of a pure function (§8) of amount,
// paidAmount, the effective due date, the first allocation's date and
// today. Recomputed here for every installment of every ACTIVE plan with
// exactly the inputs the posting path uses (recomputeInstallmentsAndFile):
// firstAllocationDate is the earliest paidAt among non-reversal allocations
// of non-cancelled collections.
//
// The effective due date comes from carryForward (§8.1 Devreden Bakiye),
// which needs the whole plan — so the check walks plans, not installments.
// carriedDueDate is a cache too: a wrong one is recorded and repaired
// alongside the status it drives.
//
// §12.3: "Statuses are the one exception — those are recomputed, since they
// legitimately change with the date." So a mismatch is both recorded (it
// means the 00:05 daily-status-sweep or a posting left a stale status — worth
// knowing) and repaired. The repair is a compare-and-swap on the exact
// status, paidAmount and carriedDueDate read here, so a posting that lands
// between the read and the write is never overwritten with a value computed
// from stale data.
//
// A CANCELLED installment is taken as cancelled — cancellation is an input to
// the derivation, not something it can infer from amounts.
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

// §12.2's `nightly-reconciliation` (02:00) job body. Every check runs
// regardless of whether an earlier one found mismatches — a bad
// Installment cache shouldn't hide an unrelated CustomerAdvance overuse.
// `now` is injected (the status check needs "today"), never read here.
export const runNightlyReconciliation = async (now: Date): Promise<NightlyReconciliationResult> => {
  const byCheck: Record<CheckName, number> = {
    INSTALLMENT_PAID_AMOUNT: await checkInstallmentPaidAmount(),
    COLLECTION_ALLOCATION_SUM: await checkCollectionAllocationSum(),
    FILE_LEDGER_BALANCE: await checkFileLedgerBalance(),
    PLAN_INV1: await checkPlanInv1(),
    ADVANCE_USED_AMOUNT: await checkAdvanceUsedAmount(),
    ACTIVE_PLAN_COUNT: await checkActivePlanCount(),
    INSTALLMENT_STATUS: await checkInstallmentStatus(istanbulDate(now)),
    WRITTEN_OFF_BALANCE: await checkWrittenOffBalance(),
    SUPERSEDED_PLAN_SUCCESSOR: await checkSupersededPlanSuccessor(),
    APPROVED_REQUEST_RESULT: await checkApprovedRequestResult(),
    SINGLE_PENDING_REQUEST: await checkSinglePendingRequest(),
  };
  const totalMismatches = Object.values(byCheck).reduce((sum, n) => sum + n, 0);

  // §20 metric. inc(…, 0) for clean checks too, so every check's series
  // exists from the first run and an alert on increase() has data to read.
  for (const check of CHECK_NAMES) {
    reconciliationMismatchesTotal.inc({ check }, byCheck[check]);
  }
  reconciliationLastRunTimestamp.set(Math.floor(now.getTime() / 1000));

  if (totalMismatches > 0) {
    // The alert line. One per run, stable message and fields, so a log-based
    // alert rule can key on `alert: 'RECONCILIATION_MISMATCH'`; the per-row
    // detail is in the individual 'fatal' lines above and in
    // ReconciliationFinding.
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
