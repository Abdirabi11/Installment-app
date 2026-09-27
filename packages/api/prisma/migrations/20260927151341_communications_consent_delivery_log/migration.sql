-- CreateEnum
CREATE TYPE "Language" AS ENUM ('TR', 'EN');

-- CreateEnum
CREATE TYPE "ChannelPreference" AS ENUM ('SMS', 'EMAIL');

-- CreateEnum
CREATE TYPE "NotificationChannel" AS ENUM ('SMS', 'EMAIL');

-- CreateEnum
CREATE TYPE "NotificationStatus" AS ENUM ('SENDING', 'SENT', 'FAILED', 'SKIPPED_NO_CONSENT', 'SKIPPED_DISABLED', 'SKIPPED_NO_ADDRESS');

-- AlterTable
ALTER TABLE "Customer" ADD COLUMN     "channelPreference" "ChannelPreference" NOT NULL DEFAULT 'SMS',
ADD COLUMN     "communicationConsent" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "consentUpdatedAt" TIMESTAMP(3),
ADD COLUMN     "preferredLanguage" "Language" NOT NULL DEFAULT 'TR';

-- CreateTable
CREATE TABLE "NotificationDeliveryLog" (
    "id" UUID NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "template" TEXT NOT NULL,
    "customerId" UUID,
    "channel" "NotificationChannel",
    "language" "Language",
    "recipientMasked" TEXT,
    "status" "NotificationStatus" NOT NULL,
    "provider" TEXT,
    "providerMessageId" TEXT,
    "error" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "sentAt" TIMESTAMP(3),

    CONSTRAINT "NotificationDeliveryLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "NotificationDeliveryLog_dedupeKey_key" ON "NotificationDeliveryLog"("dedupeKey");

-- CreateIndex
CREATE INDEX "NotificationDeliveryLog_customerId_createdAt_idx" ON "NotificationDeliveryLog"("customerId", "createdAt");

-- CreateIndex
CREATE INDEX "NotificationDeliveryLog_status_updatedAt_idx" ON "NotificationDeliveryLog"("status", "updatedAt");
