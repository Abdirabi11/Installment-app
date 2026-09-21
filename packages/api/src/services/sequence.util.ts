import type { Prisma } from '@prisma/client';

// §7 closing note: "Number generation (fileNo, receiptNo) uses per-year
// Postgres sequences inside the creating transaction — never COUNT(*) + 1,
// which duplicates under concurrency." The sequence name is a Postgres
// identifier, which cannot be bound as a query parameter, so this is the one
// place that legitimately falls back to $queryRawUnsafe/$executeRawUnsafe —
// `now` is server-derived (never user input) and its year is range-checked
// before it ever touches a string that reaches the database.
export const nextPerYearSequenceValue = async (
  tx: Prisma.TransactionClient,
  sequenceBaseName: string,
  now: Date,
): Promise<{ year: number; value: bigint }> => {
  const year = now.getFullYear();
  if (!Number.isInteger(year) || year < 2000 || year > 2100) {
    throw new Error(`Refusing to generate a sequence name for implausible year: ${year}`);
  }
  const sequenceName = `${sequenceBaseName}_${year}`;

  await tx.$executeRawUnsafe(`CREATE SEQUENCE IF NOT EXISTS "${sequenceName}" START 1`);
  const rows = await tx.$queryRawUnsafe<Array<{ nextval: bigint | string }>>(
    `SELECT nextval('"${sequenceName}"') AS nextval`,
  );
  const n = rows[0]?.nextval;
  if (n === undefined) {
    throw new Error(`Failed to generate a value from sequence ${sequenceName}`);
  }
  return { year, value: BigInt(n) };
};

export const generateFileNo = async (tx: Prisma.TransactionClient, now: Date): Promise<string> => {
  const { year, value } = await nextPerYearSequenceValue(tx, 'file_no_seq', now);
  return `ALC-${year}-${value.toString().padStart(6, '0')}`;
};

export const generateReceiptNo = async (tx: Prisma.TransactionClient, now: Date): Promise<string> => {
  const { year, value } = await nextPerYearSequenceValue(tx, 'receipt_no_seq', now);
  return `RCP-${year}-${value.toString().padStart(6, '0')}`;
};
