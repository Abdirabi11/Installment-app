import { FINANCIAL_AUDIT_ACTIONS, financialAuditActionSchema } from '@alacak-takip/shared';
import { Prisma } from '@prisma/client';
import { z } from 'zod';

import { prisma } from '../../db.js';
import { decimalToMinorUnits } from '../../services/money.util.js';

// The financial audit trail (audit_logs rows whose action moves money or
// debt), with each row's file, customer and actor resolved. One page of
// audit rows is picked first (index (action, occurredAt) / (userId,
// occurredAt)); only those rows are then joined to their records.
//
// audit_logs."entityId" is text. It is cast to uuid only after a format
// check, so a non-uuid id can never make the cast throw.

const UUID_RE = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';

export type FinancialAuditFilter = {
  action: (typeof FINANCIAL_AUDIT_ACTIONS)[number] | undefined;
  userId: string | undefined;
  from: Date | undefined; // inclusive
  to: Date | undefined; // exclusive
};

const filterSql = (f: FinancialAuditFilter): Prisma.Sql => {
  const actions: string[] = f.action ? [f.action] : [...FINANCIAL_AUDIT_ACTIONS];
  return Prisma.sql`
    a.action = ANY(${actions}::text[])
    ${f.userId ? Prisma.sql`AND a."userId" = ${f.userId}::uuid` : Prisma.empty}
    ${f.from ? Prisma.sql`AND a."occurredAt" >= ${f.from}` : Prisma.empty}
    ${f.to ? Prisma.sql`AND a."occurredAt" < ${f.to}` : Prisma.empty}
  `;
};

const decimalOrNull = z
  .custom<Prisma.Decimal | string | number | null>((v) => v === null || v instanceof Prisma.Decimal || typeof v === 'string' || typeof v === 'number')
  .transform((v) => (v === null ? null : decimalToMinorUnits(new Prisma.Decimal(String(v)))));

const rowSchema = z.object({
  id: z.coerce.bigint(),
  occurredAt: z.date(),
  action: financialAuditActionSchema,
  newValue: z.unknown(),
  note: z.string().nullable(),
  userId: z.string().nullable(),
  userName: z.string().nullable(),
  fileId: z.string().nullable(),
  fileNo: z.string().nullable(),
  customerId: z.string().nullable(),
  customerNo: z.string().nullable(),
  customerName: z.string().nullable(),
  entityAmount: decimalOrNull,
});
export type FinancialAuditRow = z.infer<typeof rowSchema>;

export const findFinancialAuditRows = async (
  filter: FinancialAuditFilter,
  page: { offset: number; limit: number },
): Promise<{ rows: FinancialAuditRow[]; total: number }> => {
  const where = filterSql(filter);
  const [rows, counted] = await Promise.all([
    prisma.$queryRaw<unknown[]>`
      WITH page AS (
        SELECT a.id, a."occurredAt", a.action, a."entityType", a."newValue", a.note, a."userId",
               CASE WHEN a."entityId" ~ ${UUID_RE} THEN a."entityId"::uuid END AS eid,
               CASE WHEN a."newValue"->>'fileId' ~ ${UUID_RE} THEN (a."newValue"->>'fileId')::uuid END AS "valueFileId"
        FROM audit_logs a
        WHERE ${where}
        ORDER BY a."occurredAt" DESC, a.id DESC
        OFFSET ${page.offset} LIMIT ${page.limit}
      ),
      resolved AS (
        SELECT p.*,
               c.amount AS "collectionAmount",
               CASE p."entityType"
                 WHEN 'ReceivableFile' THEN p.eid
                 WHEN 'Collection' THEN c."fileId"
                 WHEN 'InstallmentPlan' THEN ip."fileId"
                 WHEN 'Refund' THEN r."fileId"
                 ELSE p."valueFileId" -- CustomerAdvance (advance.apply): the file it was applied to
               END AS "fileId"
        FROM page p
        LEFT JOIN "Collection" c ON p."entityType" = 'Collection' AND c.id = p.eid
        LEFT JOIN "InstallmentPlan" ip ON p."entityType" = 'InstallmentPlan' AND ip.id = p.eid
        LEFT JOIN "Refund" r ON p."entityType" = 'Refund' AND r.id = p.eid
      )
      SELECT rs.id, rs."occurredAt", rs.action, rs."newValue", rs.note,
             rs."userId"::text AS "userId", u."fullName" AS "userName",
             f.id::text AS "fileId", f."fileNo",
             cu.id::text AS "customerId", cu."customerNo", cu."fullName" AS "customerName",
             CASE rs.action
               WHEN 'collection.cancel' THEN rs."collectionAmount"
               WHEN 'collection.correct' THEN rs."collectionAmount"
               WHEN 'plan.activate' THEN f."totalAmount"
             END AS "entityAmount"
      FROM resolved rs
      LEFT JOIN "User" u ON u.id = rs."userId"
      LEFT JOIN "ReceivableFile" f ON f.id = rs."fileId"
      LEFT JOIN "Customer" cu ON cu.id = f."customerId"
      ORDER BY rs."occurredAt" DESC, rs.id DESC
    `,
    prisma.$queryRaw<Array<{ total: bigint }>>`SELECT COUNT(*) AS total FROM audit_logs a WHERE ${where}`,
  ]);
  return {
    rows: z.array(rowSchema).parse(rows),
    total: Number(counted[0]?.total ?? 0n),
  };
};

// Everyone who appears in the trail, for the user filter.
export const findFinancialAuditActors = async (): Promise<Array<{ id: string; name: string }>> => {
  const rows = await prisma.$queryRaw<unknown[]>`
    SELECT u.id::text AS id, u."fullName" AS name
    FROM "User" u
    WHERE EXISTS (
      SELECT 1 FROM audit_logs a
      WHERE a."userId" = u.id AND a.action = ANY(${[...FINANCIAL_AUDIT_ACTIONS]}::text[])
    )
    ORDER BY u."fullName", u.id
  `;
  return z.array(z.object({ id: z.string(), name: z.string() })).parse(rows);
};
