-- Backfill the DEBT ledger line (§5) for files activated before plan
-- activation started writing one.
--
-- Until this release, activatePlan booked no DEBT entry: a file's statement
-- started at 0 and ran negative with every payment, and the ledger alone
-- could not say what a file owes (§12.3). activatePlan now writes one DEBT
-- debit for the file's totalAmount; this gives every file that has been
-- live (ACTIVE, COMPLETED, WRITTEN_OFF) and lacks one the same line.
--
-- • Append-only: inserts only, nothing existing is touched.
-- • Idempotent: a file that already has a DEBT line is skipped, so the
--   statement is safe to run again.
-- • Dated to when the debt arose — the plan's first activation (else the
--   file's openedAt) — and stamped just before the file's earliest ledger
--   row, so on that day the statement still opens on the debt.
-- • Audited: one audit_logs row per backfilled file (system action, no user).
WITH missing AS (
  SELECT
    f.id AS "fileId",
    f."customerId",
    f."totalAmount",
    f.currency,
    f."fileNo",
    COALESCE(
      (SELECT MIN(p."activatedAt") FROM "InstallmentPlan" p WHERE p."fileId" = f.id AND p."activatedAt" IS NOT NULL),
      f."openedAt"
    ) AS "debtAt",
    (SELECT MIN(le."createdAt") FROM "LedgerEntry" le WHERE le."fileId" = f.id) AS "firstEntryAt"
  FROM "ReceivableFile" f
  WHERE f.status IN ('ACTIVE', 'COMPLETED', 'WRITTEN_OFF')
    AND NOT EXISTS (
      SELECT 1 FROM "LedgerEntry" d WHERE d."fileId" = f.id AND d."entryType" = 'DEBT'
    )
),
inserted AS (
  INSERT INTO "LedgerEntry" (
    id, "customerId", "fileId", "entryDate", "entryType", debit, credit, currency,
    description, "sourceType", "sourceId", "createdAt"
  )
  SELECT
    gen_random_uuid(),
    m."customerId",
    m."fileId",
    m."debtAt"::date,
    'DEBT'::"LedgerEntryType",
    m."totalAmount",
    0,
    m.currency,
    'Debt: ' || m."fileNo" || ' (backfilled)',
    'ReceivableFile',
    m."fileId",
    LEAST(m."debtAt", COALESCE(m."firstEntryAt", m."debtAt")) - INTERVAL '1 millisecond'
  FROM missing m
  RETURNING "fileId", debit
)
INSERT INTO "audit_logs" ("userId", action, "entityType", "entityId", "newValue", note)
SELECT
  NULL,
  'ledger.debt_backfill',
  'ReceivableFile',
  i."fileId"::text,
  jsonb_build_object('entryType', 'DEBT', 'debit', i.debit::text),
  'DEBT ledger line backfilled by migration 20260928170000_backfill_debt_ledger (plan activation did not write one before this release)'
FROM inserted i;
