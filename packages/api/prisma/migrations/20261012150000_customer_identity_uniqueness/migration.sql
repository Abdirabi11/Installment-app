-- §13.1 customer identity & single-branch rule (client, 2026-10).
--
-- 1. TCKN, VKN and the primary phone are unique among live customers
--    (deletedAt IS NULL). TCKN/VKN are compared by their HMAC blind index;
--    the phone by customer_phone_key(), the SQL twin of domain phoneKey():
--    "0532 123 45 67", "+90 532 123 45 67" and "5321234567" are one number.
-- 2. CustomerBranchAccess: ACCOUNTING / GENERAL_MANAGER grant another branch
--    access to an existing customer instead of that branch registering a
--    duplicate. Never deleted or rewritten: a revoke stamps revokedAt.
--
-- Partial and expression indexes cannot be written in schema.prisma; they
-- are listed in comments there and live only here (as INV-5's index does).

-- ── Phone key ────────────────────────────────────────────────────────────
-- Rules, first match wins (d = digits only) — keep identical to
-- packages/domain/src/customer/phoneKey.ts:
--   no digits → NULL; leading + → '+'||d; 00… → '+'||d minus 00;
--   12 digits 90… → '+'||d; 11 digits 0… → '+90'||d minus 0;
--   10 digits → '+90'||d; otherwise d.
CREATE FUNCTION customer_phone_key(p text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT CASE
    WHEN s.d = '' THEN NULL
    WHEN s.plus THEN '+' || s.d
    WHEN s.d LIKE '00%' THEN '+' || substr(s.d, 3)
    WHEN s.d LIKE '90%' AND length(s.d) = 12 THEN '+' || s.d
    WHEN s.d LIKE '0%' AND length(s.d) = 11 THEN '+90' || substr(s.d, 2)
    WHEN length(s.d) = 10 THEN '+90' || s.d
    ELSE s.d
  END
  FROM (SELECT regexp_replace(p, '[^0-9]', '', 'g') AS d, left(btrim(p), 1) = '+' AS plus) AS s
$$;

-- ── Pre-flight: refuse to guess which duplicate is the real customer ─────
-- Merging two profiles moves files, collections and ledger lines; that is a
-- decision for the clinic, not for a migration. Any live duplicate stops the
-- migration, naming the customer numbers involved, before anything changes.
DO $$
DECLARE
  dup text;
BEGIN
  SELECT string_agg(x.which || ': ' || x.nos, '; ') INTO dup
  FROM (
    SELECT 'TCKN' AS which, string_agg("customerNo", ', ' ORDER BY "customerNo") AS nos
      FROM "Customer" WHERE "deletedAt" IS NULL AND "nationalIdIdx" IS NOT NULL
      GROUP BY "nationalIdIdx" HAVING count(*) > 1
    UNION ALL
    SELECT 'VKN', string_agg("customerNo", ', ' ORDER BY "customerNo")
      FROM "Customer" WHERE "deletedAt" IS NULL AND "taxNoIdx" IS NOT NULL
      GROUP BY "taxNoIdx" HAVING count(*) > 1
    UNION ALL
    SELECT 'Telefon', string_agg("customerNo", ', ' ORDER BY "customerNo")
      FROM "Customer" WHERE "deletedAt" IS NULL AND customer_phone_key("phone") IS NOT NULL
      GROUP BY customer_phone_key("phone") HAVING count(*) > 1
  ) AS x;
  IF dup IS NOT NULL THEN
    RAISE EXCEPTION 'Duplicate live customers must be resolved before identity uniqueness can be enforced: %', dup;
  END IF;
END $$;

-- ── Uniqueness among live customers ──────────────────────────────────────
CREATE UNIQUE INDEX "Customer_nationalIdIdx_live_key" ON "Customer" ("nationalIdIdx") WHERE "deletedAt" IS NULL;
CREATE UNIQUE INDEX "Customer_taxNoIdx_live_key" ON "Customer" ("taxNoIdx") WHERE "deletedAt" IS NULL;
CREATE UNIQUE INDEX "Customer_phone_key_live_key" ON "Customer" (customer_phone_key("phone")) WHERE "deletedAt" IS NULL;

-- ── Branch access grants ─────────────────────────────────────────────────
CREATE TABLE "CustomerBranchAccess" (
    "id" UUID NOT NULL,
    "customerId" UUID NOT NULL,
    "branchId" UUID NOT NULL,
    "assignedUserId" UUID,
    "reason" TEXT NOT NULL,
    "grantedById" UUID NOT NULL,
    "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "revokedById" UUID,
    "revokeReason" TEXT,

    CONSTRAINT "CustomerBranchAccess_pkey" PRIMARY KEY ("id"),
    -- A revoke is all-or-nothing: when, by whom and why.
    CONSTRAINT "CustomerBranchAccess_revoke_complete" CHECK (
      ("revokedAt" IS NULL AND "revokedById" IS NULL AND "revokeReason" IS NULL)
      OR ("revokedAt" IS NOT NULL AND "revokedById" IS NOT NULL AND "revokeReason" IS NOT NULL)
    )
);

CREATE INDEX "CustomerBranchAccess_customerId_idx" ON "CustomerBranchAccess"("customerId");
CREATE INDEX "CustomerBranchAccess_branchId_assignedUserId_idx" ON "CustomerBranchAccess"("branchId", "assignedUserId");
CREATE UNIQUE INDEX "CustomerBranchAccess_one_active_key" ON "CustomerBranchAccess" ("customerId", "branchId") WHERE "revokedAt" IS NULL;

ALTER TABLE "CustomerBranchAccess" ADD CONSTRAINT "CustomerBranchAccess_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CustomerBranchAccess" ADD CONSTRAINT "CustomerBranchAccess_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A grant is history: never deleted, and once revoked never changed again.
-- The only write an active grant accepts is its revoke (and, for a branch
-- reorganisation, a new assignee) — never a different customer, branch,
-- grantor, date or reason.
CREATE FUNCTION customer_branch_access_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'CustomerBranchAccess is append-only';
  END IF;
  IF OLD."revokedAt" IS NOT NULL THEN
    RAISE EXCEPTION 'A revoked CustomerBranchAccess cannot change';
  END IF;
  IF NEW."customerId" <> OLD."customerId" OR NEW."branchId" <> OLD."branchId"
     OR NEW."grantedById" <> OLD."grantedById" OR NEW."grantedAt" <> OLD."grantedAt"
     OR NEW."reason" <> OLD."reason" THEN
    RAISE EXCEPTION 'A CustomerBranchAccess grant cannot be rewritten; revoke it and grant again';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER customer_branch_access_no_rewrite BEFORE UPDATE OR DELETE ON "CustomerBranchAccess"
  FOR EACH ROW EXECUTE FUNCTION customer_branch_access_guard();
