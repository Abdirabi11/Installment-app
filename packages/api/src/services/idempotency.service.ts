import { prisma } from '../db.js';

// ══════════ idempotency-gc (§12.2, 03:00) ══════════
// Deletes expired records in bounded batches, so one run never holds a long
// lock or builds one enormous transaction on a large backlog. Idempotent:
// rerunning simply finds nothing left to delete.
// Timezone: Prisma stores DateTime as UTC in a zone-less TIMESTAMP column, but
// a Date bound into a raw query arrives as timestamptz and Postgres converts it
// using the *session* TimeZone when comparing. On a non-UTC server (e.g.
// Europe/Istanbul, +3) a bare `"expiresAt" <= ${now}` compares against
// now+3h and purges live records. AT TIME ZONE 'UTC' pins the comparison.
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
