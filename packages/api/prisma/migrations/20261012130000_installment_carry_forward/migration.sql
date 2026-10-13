-- §8.1 Devreden Bakiye (client, 2026-10): a partly paid installment's
-- remainder is carried forward to a later open installment and falls due
-- on that installment's date. Amounts, allocations and the contractual
-- dueDate are untouched (INV-3, INV-4, INV-6); only this derived cache is
-- added, maintained like status and paidAmount (posting, cancellation,
-- nightly reconciliation). Rule = domain state/carryForward.ts.

ALTER TABLE "Installment" ADD COLUMN "carriedDueDate" DATE;

-- Backfill for the plans in force. Order = allocation order (dueDate, seq)
-- over non-cancelled installments. A partly paid installment carries to
-- the next untouched open installment (paidAmount = 0), else to the last
-- open installment after it, else nowhere.
WITH inst AS (
  SELECT i.id, i."planId", i."dueDate", i.amount, i."paidAmount",
         ROW_NUMBER() OVER (PARTITION BY i."planId" ORDER BY i."dueDate", i.seq) AS rn
  FROM "Installment" i
  JOIN "InstallmentPlan" p ON p.id = i."planId" AND p.status = 'ACTIVE'
  WHERE i.status <> 'CANCELLED'
),
carry AS (
  SELECT src.id,
         COALESCE(
           (SELECT n."dueDate" FROM inst n
             WHERE n."planId" = src."planId" AND n.rn > src.rn AND n."paidAmount" = 0 AND n.amount > 0
             ORDER BY n.rn ASC LIMIT 1),
           (SELECT n."dueDate" FROM inst n
             WHERE n."planId" = src."planId" AND n.rn > src.rn AND n."paidAmount" < n.amount
             ORDER BY n.rn DESC LIMIT 1)
         ) AS carried
  FROM inst src
  WHERE src."paidAmount" > 0 AND src."paidAmount" < src.amount
)
UPDATE "Installment" i
SET "carriedDueDate" = c.carried
FROM carry c
WHERE c.id = i.id AND c.carried IS NOT NULL;

-- Status is derived from the effective due date from now on: a carried
-- remainder whose new date has not passed is PARTIAL, not PARTIAL_OVERDUE
-- (today on the İstanbul calendar, as everywhere else).
UPDATE "Installment"
SET status = 'PARTIAL'
WHERE status = 'PARTIAL_OVERDUE'
  AND "carriedDueDate" IS NOT NULL
  AND "carriedDueDate" >= (now() AT TIME ZONE 'Europe/Istanbul')::date;
