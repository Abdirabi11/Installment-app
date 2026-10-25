import { prisma } from '../db.js';










export const purgeExpiredIdempotencyRecords = async (now: Date, batchSize = 5_000): Promise<number> => {
  let total = 0;
  for (;;) {
    const deleted = await prisma.$executeRaw`
      DELETE FROM "IdempotencyRecord"
      WHERE key IN (
        SELECT key FROM "IdempotencyRecord"
        WHERE "expiresAt" <= (${now}::timestamptz AT TIME ZONE 'UTC')
        LIMIT ${batchSize}
      )`;
    total += deleted;
    if (deleted < batchSize) {
      return total;
    }
  }
};
