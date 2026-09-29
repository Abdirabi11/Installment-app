-- §6.1 rotation grace window: record that a Session row was consumed by
-- refresh rotation (and by which client), as opposed to revoked by logout,
-- admin termination or reuse detection.
-- AlterTable
ALTER TABLE "Session" ADD COLUMN     "rotatedAt" TIMESTAMP(3),
ADD COLUMN     "rotatedByIp" TEXT,
ADD COLUMN     "rotatedByUserAgent" TEXT;

