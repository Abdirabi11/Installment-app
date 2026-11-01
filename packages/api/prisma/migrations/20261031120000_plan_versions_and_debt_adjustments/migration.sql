-- Vade değiştirme, borç azaltma, borç silme (client, 2026-10-31).
-- A due-date change or a debt reduction never edits an installment: the plan
-- in force becomes SUPERSEDED (INV-6) and a new ACTIVE version holds the open
-- remainders (changeKind, Installment.sourceInstallmentId). A reduction or a
-- write-off is recorded in DebtAdjustment, the source of its DISCOUNT /
-- WRITE_OFF ledger line. Additive only; existing plans become INITIAL.

-- CreateEnum
CREATE TYPE "PlanChangeKind" AS ENUM ('INITIAL', 'DUE_DATE_CHANGE', 'DEBT_REDUCTION');

-- CreateEnum
CREATE TYPE "DebtAdjustmentKind" AS ENUM ('REDUCTION', 'WRITE_OFF');

-- AlterTable
ALTER TABLE "Installment" ADD COLUMN     "sourceInstallmentId" UUID;

-- AlterTable
ALTER TABLE "InstallmentPlan" ADD COLUMN     "changeKind" "PlanChangeKind" NOT NULL DEFAULT 'INITIAL',
ADD COLUMN     "changeReason" TEXT,
ADD COLUMN     "changedById" UUID;

-- CreateTable
CREATE TABLE "DebtAdjustment" (
    "id" UUID NOT NULL,
    "fileId" UUID NOT NULL,
    "customerId" UUID NOT NULL,
    "kind" "DebtAdjustmentKind" NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "reason" TEXT NOT NULL,
    "fromPlanId" UUID NOT NULL,
    "toPlanId" UUID,
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DebtAdjustment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DebtAdjustment_fileId_createdAt_idx" ON "DebtAdjustment"("fileId", "createdAt");

-- AddForeignKey
ALTER TABLE "DebtAdjustment" ADD CONSTRAINT "DebtAdjustment_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "ReceivableFile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DebtAdjustment" ADD CONSTRAINT "DebtAdjustment_toPlanId_fkey" FOREIGN KEY ("toPlanId") REFERENCES "InstallmentPlan"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Installment" ADD CONSTRAINT "Installment_sourceInstallmentId_fkey" FOREIGN KEY ("sourceInstallmentId") REFERENCES "Installment"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- DebtAdjustment is append-only, like Collection and Refund (INV-4): the
-- runtime role may not change or remove a row. Guarded like the audit_logs
-- REVOKE — a no-op where app_user is not provisioned (local development).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    EXECUTE 'REVOKE UPDATE, DELETE ON "DebtAdjustment" FROM app_user';
  END IF;
END $$;
