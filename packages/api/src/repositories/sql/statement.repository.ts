import { Prisma } from '@prisma/client';
import { z } from 'zod';

import { prisma } from '../../db.js';
import { decimalToMinorUnits } from '../../services/money.util.js';

// Prisma maps NUMERIC/DECIMAL columns coming back from $queryRaw to
// Prisma.Decimal instances, not plain strings or numbers — decimal.js
// objects that stringify exactly via toString(), never through a float.
const decimalLikeSchema = z.custom<Prisma.Decimal | string | number>(
  (val) => val instanceof Prisma.Decimal || typeof val === 'string' || typeof val === 'number',
  { message: 'Expected a Decimal-like value' },
).transform((val) => new Prisma.Decimal(String(val)));

// The raw row shape, as it comes back from Postgres. Strict Zod schema per
// the brief: every column name and type is asserted, not assumed.
const rawStatementRowSchema = z.object({
  id: z.string().uuid(),
  entryDate: z.coerce.date(),
  entryType: z.enum([
    'DEBT',
    'COLLECTION',
    'REFUND',
    'WRITE_OFF',
    'DISCOUNT',
    'ADVANCE_IN',
    'ADVANCE_APPLIED',
    'REVERSAL',
  ]),
  description: z.string(),
  debit: decimalLikeSchema,
  credit: decimalLikeSchema,
  runningBalance: decimalLikeSchema,
  fileId: z.string().uuid().nullable(),
  sourceType: z.string(),
  sourceId: z.string(),
  reversesId: z.string().uuid().nullable(),
});

export type StatementLine = {
  id: string;
  entryDate: Date;
  entryType: string;
  description: string;
  debit: string; // minor units
  credit: string; // minor units
  runningBalance: string; // minor units, signed (debit - credit, cumulative)
  fileId: string | null;
  sourceType: string;
  sourceId: string;
  reversesId: string | null;
};

// §12.3/§19 — statement lines from LedgerEntry ordered by (entryDate,
// createdAt), running balance computed in the database via a window
// function so the arithmetic never leaves Postgres's exact NUMERIC domain.
// Cancelled collections' REVERSAL entries are never filtered out here —
// hiding them would make the statement disagree with the audit trail.
export const getAccountStatement = async (customerId: string, fileId?: string): Promise<StatementLine[]> => {
  const fileFilter = fileId ? Prisma.sql`AND "fileId" = ${fileId}::uuid` : Prisma.empty;

  const rows = await prisma.$queryRaw`
    SELECT
      id,
      "entryDate",
      "entryType",
      description,
      debit,
      credit,
      SUM(debit - credit) OVER (ORDER BY "entryDate" ASC, "createdAt" ASC) AS "runningBalance",
      "fileId",
      "sourceType",
      "sourceId",
      "reversesId"
    FROM "LedgerEntry"
    WHERE "customerId" = ${customerId}::uuid
    ${fileFilter}
    ORDER BY "entryDate" ASC, "createdAt" ASC
  `;

  const parsed = z.array(rawStatementRowSchema).parse(rows);

  return parsed.map((row) => ({
    id: row.id,
    entryDate: row.entryDate,
    entryType: row.entryType,
    description: row.description,
    debit: decimalToMinorUnits(row.debit).toString(),
    credit: decimalToMinorUnits(row.credit).toString(),
    runningBalance: decimalToMinorUnits(row.runningBalance).toString(),
    fileId: row.fileId,
    sourceType: row.sourceType,
    sourceId: row.sourceId,
    reversesId: row.reversesId,
  }));
};
