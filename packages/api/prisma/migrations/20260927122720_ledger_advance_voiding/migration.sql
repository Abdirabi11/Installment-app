-- AlterTable
ALTER TABLE "Collection" ADD COLUMN     "fundedByAdvanceId" UUID;

-- AlterTable
ALTER TABLE "CustomerAdvance" ADD COLUMN     "voidedAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "CustomerAdvance_customerId_voidedAt_idx" ON "CustomerAdvance"("customerId", "voidedAt");

-- CreateIndex
CREATE INDEX "CustomerAdvance_sourceCollectionId_idx" ON "CustomerAdvance"("sourceCollectionId");

-- AddForeignKey
ALTER TABLE "Collection" ADD CONSTRAINT "Collection_fundedByAdvanceId_fkey" FOREIGN KEY ("fundedByAdvanceId") REFERENCES "CustomerAdvance"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Backfill: collections created by applying an advance before this column
-- existed. advance.service always wrote this exact description, so the
-- advance id can be recovered from it; only ids that really exist are linked.
UPDATE "Collection" c
SET "fundedByAdvanceId" = a.id
FROM "CustomerAdvance" a
WHERE c."fundedByAdvanceId" IS NULL
  AND c.description LIKE 'Applied from customer advance %'
  AND a.id::text = substring(c.description from 'Applied from customer advance ([0-9a-f-]{36})');
