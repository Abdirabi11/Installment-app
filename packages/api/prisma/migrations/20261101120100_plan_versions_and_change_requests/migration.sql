-- Vade değiştirme, borç azaltma, borç silme as requests (client, 2026-11-01),
-- part 2 of 2. Spec §25 pattern: a user with the request grant creates a
-- ChangeRequest; a holder of the matching *_APPROVE grant approves or
-- rejects it. Approval creates a new InstallmentPlan version (§24, INV-6)
-- that names the request (changeRequestId). Additive only: new enums, a new
-- table, nullable columns.

-- CreateEnum
CREATE TYPE "ChangeRequestKind" AS ENUM ('DUE_DATE_CHANGE', 'DEBT_REDUCTION', 'DEBT_WRITE_OFF', 'RESTRUCTURE');

-- CreateEnum
CREATE TYPE "ChangeRequestStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED', 'STALE');

-- AlterTable
ALTER TABLE "DebtAdjustment" ADD COLUMN     "changeRequestId" UUID,
ADD COLUMN     "ledgerEntryId" UUID;

-- AlterTable
ALTER TABLE "InstallmentPlan" ADD COLUMN     "changeRequestId" UUID;

-- CreateTable
CREATE TABLE "ChangeRequest" (
    "id" UUID NOT NULL,
    "fileId" UUID NOT NULL,
    "branchId" UUID NOT NULL,
    "kind" "ChangeRequestKind" NOT NULL,
    "status" "ChangeRequestStatus" NOT NULL DEFAULT 'PENDING',
    "basePlanId" UUID NOT NULL,
    "payload" JSONB NOT NULL,
    "snapshot" JSONB NOT NULL,
    "reason" TEXT NOT NULL,
    "requestedById" UUID NOT NULL,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "requestIp" TEXT,
    "decidedById" UUID,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "decisionIp" TEXT,
    "resultPlanId" UUID,

    CONSTRAINT "ChangeRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ChangeRequest_fileId_status_idx" ON "ChangeRequest"("fileId", "status");

-- CreateIndex
CREATE INDEX "ChangeRequest_branchId_status_idx" ON "ChangeRequest"("branchId", "status");

-- CreateIndex
CREATE INDEX "ChangeRequest_status_requestedAt_idx" ON "ChangeRequest"("status", "requestedAt");

-- CreateIndex
CREATE INDEX "DebtAdjustment_changeRequestId_idx" ON "DebtAdjustment"("changeRequestId");

-- One PENDING request per file (409 PENDING_REQUEST_EXISTS). The service
-- checks under the file lock; this index makes it true even for a writer
-- that forgets the lock. Not expressible in schema.prisma.
CREATE UNIQUE INDEX "ChangeRequest_one_pending_per_file" ON "ChangeRequest"("fileId") WHERE status = 'PENDING';

-- AddForeignKey
ALTER TABLE "InstallmentPlan" ADD CONSTRAINT "InstallmentPlan_changeRequestId_fkey" FOREIGN KEY ("changeRequestId") REFERENCES "ChangeRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChangeRequest" ADD CONSTRAINT "ChangeRequest_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "ReceivableFile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChangeRequest" ADD CONSTRAINT "ChangeRequest_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChangeRequest" ADD CONSTRAINT "ChangeRequest_basePlanId_fkey" FOREIGN KEY ("basePlanId") REFERENCES "InstallmentPlan"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChangeRequest" ADD CONSTRAINT "ChangeRequest_resultPlanId_fkey" FOREIGN KEY ("resultPlanId") REFERENCES "InstallmentPlan"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DebtAdjustment" ADD CONSTRAINT "DebtAdjustment_changeRequestId_fkey" FOREIGN KEY ("changeRequestId") REFERENCES "ChangeRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A request's terms are fixed once filed: only the decision fields change,
-- and only away from PENDING, once. Deleting is revoked from the runtime
-- role below (same guard as DebtAdjustment — a no-op where app_user is not
-- provisioned, i.e. local development and the test database).
CREATE OR REPLACE FUNCTION change_request_guard() RETURNS trigger AS $$
BEGIN
  IF NEW."fileId" IS DISTINCT FROM OLD."fileId"
     OR NEW."branchId" IS DISTINCT FROM OLD."branchId"
     OR NEW.kind IS DISTINCT FROM OLD.kind
     OR NEW."basePlanId" IS DISTINCT FROM OLD."basePlanId"
     OR NEW.payload IS DISTINCT FROM OLD.payload
     OR NEW.snapshot IS DISTINCT FROM OLD.snapshot
     OR NEW.reason IS DISTINCT FROM OLD.reason
     OR NEW."requestedById" IS DISTINCT FROM OLD."requestedById"
     OR NEW."requestedAt" IS DISTINCT FROM OLD."requestedAt"
     OR NEW."requestIp" IS DISTINCT FROM OLD."requestIp" THEN
    RAISE EXCEPTION 'A change request''s terms cannot be rewritten';
  END IF;
  IF OLD.status <> 'PENDING' THEN
    RAISE EXCEPTION 'A decided change request cannot change again (status %)', OLD.status;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER change_request_no_rewrite BEFORE UPDATE ON "ChangeRequest"
  FOR EACH ROW EXECUTE FUNCTION change_request_guard();

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    EXECUTE 'REVOKE DELETE ON "ChangeRequest" FROM app_user';
  END IF;
END $$;
