-- AlterTable
ALTER TABLE "Customer" ADD COLUMN     "taxNoIdx" TEXT;

-- CreateIndex
CREATE INDEX "Customer_taxNoIdx_idx" ON "Customer"("taxNoIdx");
