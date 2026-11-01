import { CHANGE_REQUEST_KIND_LABELS, type StatementChangeInfo } from '@alacak-takip/shared';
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
    // Not a ledger type: a due-date change, shown where it happened (below).
    'PLAN_CHANGE',
  ]),
  description: z.string(),
  debit: decimalLikeSchema,
  credit: decimalLikeSchema,
  runningBalance: decimalLikeSchema,
  fileId: z.string().uuid().nullable(),
  sourceType: z.string(),
  sourceId: z.string(),
  reversesId: z.string().uuid().nullable(),
  changeKind: z.enum(['DUE_DATE_CHANGE', 'DEBT_REDUCTION', 'DEBT_WRITE_OFF']).nullable(),
  requestId: z.string().uuid().nullable(),
  requestedByName: z.string().nullable(),
  approvedByName: z.string().nullable(),
  changeReason: z.string().nullable(),
  planVersion: z.number().int().nullable(),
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
  // §19: a line from an approved change request (vade değişikliği, borç
  // azaltma, borç silme) — who asked, who approved, why. Null otherwise.
  change: StatementChangeInfo | null;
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

  // A due-date change moves no money, so it has no ledger line; it is shown
  // as a zero line (PLAN_CHANGE, source = the new plan version) so the
  // statement tells the file's whole story. A debt reduction and a write-off
  // appear through their own DISCOUNT / WRITE_OFF lines. §19: each of the
  // three carries talep eden, onaylayan and gerekçe from its change request
  // (an older adjustment with no request: its creator as the approver).
  // Every column of the two UNION branches is cast to one type.
  const rows = await prisma.$queryRaw`
    WITH ledger AS (
      SELECT id, "entryDate", "entryType"::text AS "entryType", description, debit, credit, "createdAt", "fileId", "sourceType", "sourceId", "reversesId"
      FROM "LedgerEntry"
      WHERE "customerId" = ${customerId}::uuid
      ${fileFilter}
    ),
    plan_changes AS (
      SELECT id, "activatedAt", version, "changeReason", "changedById", "changeRequestId", "fileId"
      FROM "InstallmentPlan"
      WHERE "changeKind" = 'DUE_DATE_CHANGE'
        AND "activatedAt" IS NOT NULL
        AND "fileId" IN (SELECT id FROM "ReceivableFile" WHERE "customerId" = ${customerId}::uuid)
      ${fileFilter}
    ),
    lines AS (
      SELECT
        l.id, l."entryDate", l."entryType", l.description, l.debit, l.credit, l."createdAt", l."fileId", l."sourceType", l."sourceId", l."reversesId",
        CASE da.kind WHEN 'REDUCTION' THEN 'DEBT_REDUCTION' WHEN 'WRITE_OFF' THEN 'DEBT_WRITE_OFF' END AS "changeKind",
        cr.id AS "requestId",
        ru."fullName" AS "requestedByName",
        COALESCE(au."fullName", cu."fullName") AS "approvedByName",
        COALESCE(cr.reason, da.reason) AS "changeReason",
        tp.version AS "planVersion"
      FROM ledger l
      LEFT JOIN "DebtAdjustment" da ON l."sourceType" = 'DebtAdjustment' AND da.id = l."sourceId"
      LEFT JOIN "ChangeRequest" cr ON cr.id = da."changeRequestId"
      LEFT JOIN "User" ru ON ru.id = cr."requestedById"
      LEFT JOIN "User" au ON au.id = cr."decidedById"
      LEFT JOIN "User" cu ON cu.id = da."createdById"
      LEFT JOIN "InstallmentPlan" tp ON tp.id = da."toPlanId"
      UNION ALL
      SELECT
        p.id,
        p."activatedAt"::date,
        'PLAN_CHANGE'::text,
        ('Vade değişikliği (plan v' || p.version || ')')::text,
        0::numeric,
        0::numeric,
        p."activatedAt",
        p."fileId",
        'InstallmentPlan'::text,
        p.id,
        NULL::uuid,
        'DUE_DATE_CHANGE'::text,
        cr.id,
        ru."fullName",
        COALESCE(au."fullName", cu."fullName"),
        COALESCE(cr.reason, p."changeReason"),
        p.version
      FROM plan_changes p
      LEFT JOIN "ChangeRequest" cr ON cr.id = p."changeRequestId"
      LEFT JOIN "User" ru ON ru.id = cr."requestedById"
      LEFT JOIN "User" au ON au.id = cr."decidedById"
      LEFT JOIN "User" cu ON cu.id = p."changedById"
    )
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
      "reversesId",
      "changeKind",
      "requestId",
      "requestedByName",
      "approvedByName",
      "changeReason",
      "planVersion"
    FROM lines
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
    change:
      row.changeKind === null
        ? null
        : {
            kind: row.changeKind,
            label: CHANGE_REQUEST_KIND_LABELS[row.changeKind],
            requestId: row.requestId,
            requestedBy: row.requestedByName,
            approvedBy: row.approvedByName,
            reason: row.changeReason,
            planVersion: row.planVersion,
          },
  }));
};
