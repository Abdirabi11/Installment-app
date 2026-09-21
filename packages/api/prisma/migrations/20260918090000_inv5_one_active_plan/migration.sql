-- INV-5: "At most one ACTIVE plan per file" — enforced in the database via
-- a partial unique index, not just application-level checking. §7, §24.
--
-- Table/column names match Prisma's default (unmapped) casing —
-- "InstallmentPlan"("fileId") — not the snake_case shown in the schema.prisma
-- comment, which was illustrative only.
CREATE UNIQUE INDEX "InstallmentPlan_one_active_plan"
  ON "InstallmentPlan" ("fileId")
  WHERE "status" = 'ACTIVE';
