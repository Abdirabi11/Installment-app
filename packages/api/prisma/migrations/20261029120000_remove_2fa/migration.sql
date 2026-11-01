-- DropForeignKey
ALTER TABLE "RecoveryCode" DROP CONSTRAINT "RecoveryCode_userId_fkey";

-- AlterTable
ALTER TABLE "Session" DROP COLUMN "mfaAt",
DROP COLUMN "stepUpAt";

-- AlterTable
ALTER TABLE "User" DROP COLUMN "totpEnabled",
DROP COLUMN "totpLastStep",
DROP COLUMN "totpSecret";

-- DropTable
DROP TABLE "RecoveryCode";

