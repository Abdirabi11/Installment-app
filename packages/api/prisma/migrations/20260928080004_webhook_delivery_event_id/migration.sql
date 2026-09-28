/*
  Warnings:

  - Added the required column `eventId` to the `WebhookDelivery` table without a default value. This is not possible if the table is not empty.

*/
-- AlterTable
ALTER TABLE "WebhookDelivery" ADD COLUMN     "eventId" TEXT NOT NULL;

-- CreateIndex
CREATE INDEX "WebhookDelivery_subscriptionId_eventId_idx" ON "WebhookDelivery"("subscriptionId", "eventId");
