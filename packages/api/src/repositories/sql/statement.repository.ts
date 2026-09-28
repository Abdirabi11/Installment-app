import { Prisma } from '@prisma/client';
import { z } from 'zod';

import { prisma } from '../../db.js';
import type { AuthContext } from '../../security/authContext.js';
import { DomainError } from '../../security/errors.js';
import { decimalToMinorUnits } from '../../services/money.util.js';
import { assertCustomerInScope, assertFileInScope, scopedFileIdsForCustomer } from '../../services/scopeGuard.js';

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
//
// §13.1 scope: the customer must be in the caller's scope, and so must the
// file when one is asked for. A customer-wide statement for a branch-scoped
// role (agent / branch manager) shows only lines for files that role can see,
// plus customer-level lines with no file — the customer's files in other
// branches or assigned to other agents are excluded, and the running balance
// is computed over exactly the lines returned.
export const getAccountStatement = async (
  auth: AuthContext,
  customerId: string,
  fileId?: string,
): Promise<StatementLine[]> => {
  await assertCustomerInScope(prisma, auth, customerId);

  let fileFilter: Prisma.Sql;
  if (fileId) {
    const file = await assertFileInScope(prisma, auth, fileId);
    if (file.customerId !== customerId) {
      throw new DomainError('STATEMENT_FILE_CUSTOMER_MISMATCH', 'fileId does not belong to the given customerId');
    }
    fileFilter = Prisma.sql`AND "fileId" = ${fileId}::uuid`;
  } else {
    const visibleFileIds = await scopedFileIdsForCustomer(prisma, auth, customerId);
    fileFilter =
      visibleFileIds === null
        ? Prisma.empty
        : Prisma.sql`AND ("fileId" IS NULL OR "fileId" = ANY(${visibleFileIds}::uuid[]))`;
  }

  const rows = await prisma.$queryRaw`
    SELECT
      id,
      "entryDate",
      "entryType",
      description,
      debit,
      credit,
      SUM(debit - credit) OVER (ORDER BY "entryDate" ASC, "createdAt" ASC, ("entryType" <> 'DEBT') ASC, id ASC) AS "runningBalance",
      "fileId",
      "sourceType",
      "sourceId",
      "reversesId"
    FROM "LedgerEntry"
    WHERE "customerId" = ${customerId}::uuid
    ${fileFilter}
    -- A file's DEBT opens its history: on an exact timestamp tie it sorts
    -- first; id makes the order (and the running balance) deterministic.
    ORDER BY "entryDate" ASC, "createdAt" ASC, ("entryType" <> 'DEBT') ASC, id ASC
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
