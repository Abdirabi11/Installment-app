import { receivableTypeSchema } from '@alacak-takip/shared';
import { Prisma, Role } from '@prisma/client';
import { z } from 'zod';

import { prisma } from '../../db.js';
import type { AuthContext } from '../../security/authContext.js';
import { ForbiddenError } from '../../security/errors.js';
import { decimalToMinorUnits } from '../../services/money.util.js';

// ══════════ Banko Ekranı — the front-desk lists ══════════
// Three paginated lists for a branch user's dashboard: installments coming
// due, collections taken, installments missed. Raw SQL because the
// "still owes something" test compares two columns (amount > paidAmount),
// which Prisma's query builder cannot express, and each list needs a
// count and a sum next to its page.
//
// §13.1: every function takes the AuthContext and applies the scope itself
// — fileScopeSql is the SQL twin of file.service.ts's fileScopeFilter, so
// an agent sees exactly the files they can open, a branch manager their
// branch, and nothing here can widen that.

const fileScopeSql = (auth: AuthContext): Prisma.Sql => {
  switch (auth.role) {
    case Role.COLLECTION_AGENT:
      if (!auth.branchId) throw new ForbiddenError('Agent has no assigned branch');
      return Prisma.sql`f."branchId" = ${auth.branchId}::uuid AND f."assignedUserId" = ${auth.userId}::uuid`;
    case Role.BRANCH_MANAGER:
      if (!auth.branchId) throw new ForbiddenError('Branch manager has no assigned branch');
      return Prisma.sql`f."branchId" = ${auth.branchId}::uuid`;
    case Role.ACCOUNTING:
    case Role.GENERAL_MANAGER:
      return Prisma.sql`TRUE`;
    case Role.SYSTEM_ADMIN:
      throw new ForbiddenError('SYSTEM_ADMIN has no financial/customer data access');
  }
};

// Calendar days bound as "YYYY-MM-DD" literals, never Date parameters cast
// with ::date (which would pass through the session TimeZone).
const sqlDay = (d: Date): string => d.toISOString().slice(0, 10);

const decimalLike = z
  .custom<Prisma.Decimal | string | number>((v) => v instanceof Prisma.Decimal || typeof v === 'string' || typeof v === 'number')
  .transform((v) => new Prisma.Decimal(String(v)));
const minor = (d: Prisma.Decimal): string => decimalToMinorUnits(d).toString();

const totalsSchema = z.array(z.object({ total: z.coerce.number().int(), amount: decimalLike.nullable() }));

export type Page = { page: number; pageSize: number };
export type FrontDeskPage<T> = { items: T[]; total: number; totalAmount: string; page: number; pageSize: number };

const runPaged = async <T>(
  fromWhere: Prisma.Sql,
  select: Prisma.Sql,
  amountExpr: Prisma.Sql,
  orderBy: Prisma.Sql,
  page: Page,
  rowSchema: z.ZodType<T, z.ZodTypeDef, unknown>,
): Promise<FrontDeskPage<T>> => {
  const [rows, totals] = await Promise.all([
    prisma.$queryRaw`SELECT ${select} ${fromWhere} ORDER BY ${orderBy} LIMIT ${page.pageSize} OFFSET ${(page.page - 1) * page.pageSize}`,
    prisma.$queryRaw`SELECT COUNT(*) AS total, SUM(${amountExpr}) AS amount ${fromWhere}`,
  ]);
  const t = totalsSchema.parse(totals)[0];
  return {
    items: z.array(rowSchema).parse(rows),
    total: t?.total ?? 0,
    totalAmount: t?.amount ? minor(t.amount) : '0',
    page: page.page,
    pageSize: page.pageSize,
  };
};

// ── Installments still owing something, on live files ──────────────────────

const installmentRowSchema = z
  .object({
    installmentId: z.string().uuid(),
    fileId: z.string().uuid(),
    fileNo: z.string(),
    fileType: receivableTypeSchema, // Tedavi / Ortodonti — the list badge
    customerId: z.string().uuid(),
    customerName: z.string(),
    seq: z.coerce.number().int(),
    dueDate: z.string(),
    daysOverdue: z.coerce.number().int(),
    currency: z.string(),
    amount: decimalLike,
    paidAmount: decimalLike,
  })
  .transform((r) => ({
    installmentId: r.installmentId,
    fileId: r.fileId,
    fileNo: r.fileNo,
    fileType: r.fileType,
    customerId: r.customerId,
    customerName: r.customerName,
    seq: r.seq,
    dueDate: r.dueDate, // "YYYY-MM-DD"
    daysOverdue: r.daysOverdue, // 0 when not yet due
    currency: r.currency,
    amount: minor(r.amount),
    paidAmount: minor(r.paidAmount),
    remainingAmount: minor(r.amount.minus(r.paidAmount)),
  }));
export type FrontDeskInstallment = z.output<typeof installmentRowSchema>;

// The plan in force on an ACTIVE file (not completed, written off or
// cancelled), the installment not cancelled and not fully paid.
const openInstallmentsSql = (auth: AuthContext, dueCondition: Prisma.Sql): Prisma.Sql => Prisma.sql`
  FROM "Installment" i
  JOIN "InstallmentPlan" p ON p.id = i."planId" AND p.status = 'ACTIVE'
  JOIN "ReceivableFile" f ON f.id = p."fileId" AND f.status = 'ACTIVE'
  JOIN "Customer" c ON c.id = f."customerId"
  WHERE i.status <> 'CANCELLED'
    AND i.amount > i."paidAmount"
    AND ${dueCondition}
    AND ${fileScopeSql(auth)}
`;

// §8.1 Devreden Bakiye: an open remainder is owed on its effective due date
// — the date of the installment it was carried to, its own otherwise. Both
// lists and the days-late figure read it, so a carried 2.000 ₺ shows up with
// the installment it moved to, not as missed.
const effectiveDueSql = Prisma.sql`COALESCE(i."carriedDueDate", i."dueDate")`;

const installmentSelect = (asOf: Date): Prisma.Sql => Prisma.sql`
  i.id AS "installmentId", f.id AS "fileId", f."fileNo", f.type::text AS "fileType", c.id AS "customerId", c."fullName" AS "customerName",
  i.seq, to_char(${effectiveDueSql}::timestamp, 'YYYY-MM-DD') AS "dueDate",
  GREATEST(${sqlDay(asOf)}::date - ${effectiveDueSql}, 0) AS "daysOverdue",
  f.currency, i.amount, i."paidAmount"
`;

// Alması Gereken Taksitler: due within [from, to], soonest first.
export const listExpectedInstallments = (auth: AuthContext, asOf: Date, from: Date, to: Date, page: Page): Promise<FrontDeskPage<FrontDeskInstallment>> =>
  runPaged(
    openInstallmentsSql(auth, Prisma.sql`${effectiveDueSql} >= ${sqlDay(from)}::date AND ${effectiveDueSql} <= ${sqlDay(to)}::date`),
    installmentSelect(asOf),
    Prisma.sql`i.amount - i."paidAmount"`,
    Prisma.sql`${effectiveDueSql} ASC, f."fileNo" ASC, i.seq ASC`,
    page,
    installmentRowSchema,
  );

// Alamadığı Taksitler: past due and unpaid (in part or in full), the most
// recently missed first — the ones a call can still rescue.
export const listMissedInstallments = (auth: AuthContext, asOf: Date, page: Page): Promise<FrontDeskPage<FrontDeskInstallment>> =>
  runPaged(
    openInstallmentsSql(auth, Prisma.sql`${effectiveDueSql} < ${sqlDay(asOf)}::date`),
    installmentSelect(asOf),
    Prisma.sql`i.amount - i."paidAmount"`,
    Prisma.sql`${effectiveDueSql} DESC, f."fileNo" ASC, i.seq ASC`,
    page,
    installmentRowSchema,
  );

// ── Collections taken ──────────────────────────────────────────────────────

const collectionRowSchema = z
  .object({
    collectionId: z.string().uuid(),
    receiptNo: z.string(),
    fileId: z.string().uuid(),
    fileNo: z.string(),
    fileType: receivableTypeSchema,
    customerId: z.string().uuid(),
    customerName: z.string(),
    paidAt: z.string(),
    method: z.string(),
    isDownPayment: z.boolean(),
    currency: z.string(),
    amount: decimalLike,
    postedById: z.string().uuid(),
    postedByName: z.string().nullable(),
  })
  .transform((r) => ({ ...r, amount: minor(r.amount) }));
export type FrontDeskCollection = z.output<typeof collectionRowSchema>;

// Aldığı Taksitler: cash taken in [from, to] (paidAt), newest first.
// Cancelled collections and advance applications (money already counted
// when it first came in) are left out. For an agent: what they posted
// themselves, on their own files; for a branch manager: the branch's.
export const listCollectedPayments = (auth: AuthContext, from: Date, to: Date, page: Page): Promise<FrontDeskPage<FrontDeskCollection>> => {
  const postedBy = auth.role === Role.COLLECTION_AGENT ? Prisma.sql`AND col."createdById" = ${auth.userId}::uuid` : Prisma.empty;
  return runPaged(
    Prisma.sql`
      FROM "Collection" col
      JOIN "ReceivableFile" f ON f.id = col."fileId"
      JOIN "Customer" c ON c.id = f."customerId"
      LEFT JOIN "User" u ON u.id = col."createdById"
      WHERE col."cancelledAt" IS NULL
        AND col."fundedByAdvanceId" IS NULL
        AND col."paidAt" >= ${sqlDay(from)}::date AND col."paidAt" <= ${sqlDay(to)}::date
        AND ${fileScopeSql(auth)}
        ${postedBy}
    `,
    Prisma.sql`
      col.id AS "collectionId", col."receiptNo", f.id AS "fileId", f."fileNo", f.type::text AS "fileType", c.id AS "customerId", c."fullName" AS "customerName",
      to_char(col."paidAt"::timestamp, 'YYYY-MM-DD') AS "paidAt", col.method::text AS method, col."isDownPayment",
      col.currency, col.amount, col."createdById" AS "postedById", u."fullName" AS "postedByName"
    `,
    Prisma.sql`col.amount`,
    Prisma.sql`col."paidAt" DESC, col."createdAt" DESC`,
    page,
    collectionRowSchema,
  );
};
