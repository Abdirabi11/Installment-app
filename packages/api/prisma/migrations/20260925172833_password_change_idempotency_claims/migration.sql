-- INV-13 claim-first idempotency + password change.

-- CreateEnum
CREATE TYPE "IdempotencyStatus" AS ENUM ('IN_PROGRESS', 'COMPLETED');

-- Every existing record was written by the old middleware after the request
-- finished, i.e. it is a completed response: backfill as COMPLETED, then drop
-- the default so new rows must state their status explicitly (as the schema
-- declares — no default).
ALTER TABLE "IdempotencyRecord" ADD COLUMN "status" "IdempotencyStatus" NOT NULL DEFAULT 'COMPLETED';
ALTER TABLE "IdempotencyRecord" ALTER COLUMN "status" DROP DEFAULT;
ALTER TABLE "IdempotencyRecord" ADD COLUMN "lockedUntil" TIMESTAMP(3);
ALTER TABLE "IdempotencyRecord" ALTER COLUMN "responseCode" DROP NOT NULL;
ALTER TABLE "IdempotencyRecord" ALTER COLUMN "responseBody" DROP NOT NULL;

-- Existing records hold a bare SHA-256 request hash; the new middleware
-- compares HMACs, so a pre-deploy record could never match again anyway.
-- Clear them rather than leave unkeyed hashes of request bodies (which can
-- contain national IDs) sitting in the table until they expire.
DELETE FROM "IdempotencyRecord";

-- AlterTable
ALTER TABLE "User" ADD COLUMN "mustChangePassword" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "User" ADD COLUMN "passwordChangedAt" TIMESTAMP(3);
