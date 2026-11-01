import { Prisma, ReceivableType } from '@prisma/client';
import { z } from 'zod';

import { prisma } from '../../db.js';
import { decimalToMinorUnits } from '../../services/money.util.js';

// §16 — named raw-SQL report queries, Zod-validated rows, no ORM
// query-builder gymnastics. Prisma maps NUMERIC/DECIMAL columns coming back
// from $queryRaw to Prisma.Decimal instances (not plain strings/numbers) —
// see statement.repository.ts for the same note.
const decimalLikeSchema = z
  .custom<Prisma.Decimal | string | number>(
    (val) => val instanceof Prisma.Decimal || typeof val === 'string' || typeof val === 'number',
    { message: 'Expected a Decimal-like value' },
  )
  .transform((val) => new Prisma.Decimal(String(val)));

// $queryRaw returns COUNT(...) as `bigint` (Postgres int8), which the
// pg driver already hands back as a JS `bigint` — but a FILTER'd COUNT that
// matches zero rows still needs a schema that accepts it, hence z.coerce.
const countSchema = z.coerce.bigint();

const minorUnits = (d: Prisma.Decimal): string => decimalToMinorUnits(d).toString();

// A branchId of `null`/`undefined` disables the filter entirely — Prisma's
// $queryRaw requires an explicit ::uuid cast on every interpolated
// parameter (it binds params as `text` by default), and Postgres has no
// implicit uuid = text operator.
const branchFilterSql = (branchId: string | undefined) =>
  branchId ? Prisma.sql`AND f."branchId" = ${branchId}::uuid` : Prisma.empty;

// §4 ALACAK TÜRÜ — every report / dashboard query that reads files as `f`.
export const receivableTypeFilterSql = (type: ReceivableType | undefined) =>
  type ? Prisma.sql`AND f.type::text = ${type}::text` : Prisma.empty;

// ══════════════════════════════════════════════════════════════════════
// Financial summary — §29. Grouped by branch via GROUPING SETS so one
// query returns per-branch rows AND a grand-total row (branchId IS NULL
// marks the total). Installment and Collection facts are pre-aggregated to
// one row per file in their own CTEs *before* being joined to file_base —
// joining un-aggregated child rows directly would fan out the join
// (one row per installment × one row per collection) and silently
// double/triple-count SUMs. This is the one correctness trap in every
// multi-child-table financial rollup, so every report below follows the
// same pre-aggregate-then-join shape.
// ══════════════════════════════════════════════════════════════════════
const financialSummaryRowSchema = z.object({
  branchId: z.string().uuid().nullable(),
  branchName: z.string().nullable(),
  fileCount: countSchema,
  activeFileCount: countSchema,
  completedFileCount: countSchema,
  writtenOffFileCount: countSchema,
  totalActiveDebt: decimalLikeSchema,
  totalOverdue: decimalLikeSchema,
  totalCollectedInPeriod: decimalLikeSchema,
});

export type FinancialSummaryRow = {
  branchId: string | null;
  branchName: string | null;
  fileCount: number;
  activeFileCount: number;
  completedFileCount: number;
  writtenOffFileCount: number;
  totalActiveDebt: string;
  totalOverdue: string;
  totalCollectedInPeriod: string;
};

export const getFinancialSummary = async (
  dateFrom: Date,
  dateTo: Date,
  branchId?: string,
  receivableType?: ReceivableType,
): Promise<FinancialSummaryRow[]> => {
  const rows = await prisma.$queryRaw`
    WITH file_base AS (
      SELECT f.id, f."branchId", f.status, f."totalAmount"
      FROM "ReceivableFile" f
      WHERE 1 = 1 ${branchFilterSql(branchId)} ${receivableTypeFilterSql(receivableType)}
    ),
    installment_per_file AS (
      SELECT
        p."fileId" AS "fileId",
        SUM(i.amount - i."paidAmount") FILTER (WHERE i.status IN ('OVERDUE', 'PARTIAL_OVERDUE')) AS overdue
      FROM "InstallmentPlan" p
      JOIN "Installment" i ON i."planId" = p.id
      WHERE p.status = 'ACTIVE'
      GROUP BY p."fileId"
    ),
    collection_per_file AS (
      SELECT c."fileId" AS "fileId", SUM(c.amount) AS collected
      FROM "Collection" c
      WHERE c."cancelledAt" IS NULL
        AND c."paidAt" >= ${dateFrom}::date AND c."paidAt" <= ${dateTo}::date
      GROUP BY c."fileId"
    )
    SELECT
      fb."branchId" AS "branchId",
      b.name AS "branchName",
      COUNT(DISTINCT fb.id) AS "fileCount",
      COUNT(DISTINCT fb.id) FILTER (WHERE fb.status = 'ACTIVE') AS "activeFileCount",
      COUNT(DISTINCT fb.id) FILTER (WHERE fb.status = 'COMPLETED') AS "completedFileCount",
      COUNT(DISTINCT fb.id) FILTER (WHERE fb.status = 'WRITTEN_OFF') AS "writtenOffFileCount",
      COALESCE(SUM(fb."totalAmount") FILTER (WHERE fb.status = 'ACTIVE'), 0) AS "totalActiveDebt",
      -- Only ACTIVE files are still collectible: a WRITTEN_OFF file keeps its
      -- plan as history, its unpaid installments are not "overdue" any more.
      COALESCE(SUM(ipf.overdue) FILTER (WHERE fb.status = 'ACTIVE'), 0) AS "totalOverdue",
      COALESCE(SUM(cpf.collected), 0) AS "totalCollectedInPeriod"
    FROM file_base fb
    LEFT JOIN "Branch" b ON b.id = fb."branchId"
    LEFT JOIN installment_per_file ipf ON ipf."fileId" = fb.id
    LEFT JOIN collection_per_file cpf ON cpf."fileId" = fb.id
    GROUP BY GROUPING SETS ((fb."branchId", b.name), ())
    ORDER BY "branchId" NULLS LAST
  `;

  const parsed = z.array(financialSummaryRowSchema).parse(rows);
  return parsed.map((r) => ({
    branchId: r.branchId,
    branchName: r.branchName,
    fileCount: Number(r.fileCount),
    activeFileCount: Number(r.activeFileCount),
    completedFileCount: Number(r.completedFileCount),
    writtenOffFileCount: Number(r.writtenOffFileCount),
    totalActiveDebt: minorUnits(r.totalActiveDebt),
    totalOverdue: minorUnits(r.totalOverdue),
    totalCollectedInPeriod: minorUnits(r.totalCollectedInPeriod),
  }));
};

// ══════════════════════════════════════════════════════════════════════
// Collection report — §29. daily/weekly/monthly × branch/staff/method/
// account, all in one query via GROUPING SETS: each row belongs to exactly
// one breakdown dimension, identified by the `dimension` column (derived
// from GROUPING() bitmasks, not guessed from which columns are non-null —
// a real branch/staff/method/account id can itself be NULL, e.g. an
// unassigned account, so NULL-checking the value would misclassify rows).
// ══════════════════════════════════════════════════════════════════════
const collectionReportRowSchema = z.object({
  period: z.coerce.date(),
  branchId: z.string().uuid().nullable(),
  staffId: z.string().uuid().nullable(),
  method: z.string().nullable(),
  accountId: z.string().uuid().nullable(),
  dimension: z.enum(['BRANCH', 'STAFF', 'METHOD', 'ACCOUNT', 'TOTAL']),
  collectionCount: countSchema,
  totalAmount: decimalLikeSchema,
});

export type CollectionReportRow = {
  period: Date;
  branchId: string | null;
  staffId: string | null;
  method: string | null;
  accountId: string | null;
  dimension: 'BRANCH' | 'STAFF' | 'METHOD' | 'ACCOUNT' | 'TOTAL';
  collectionCount: number;
  totalAmount: string;
};

export type CollectionReportGroupBy = 'DAY' | 'WEEK' | 'MONTH';

const DATE_TRUNC_UNIT: Record<CollectionReportGroupBy, string> = { DAY: 'day', WEEK: 'week', MONTH: 'month' };

export const getCollectionReport = async (
  dateFrom: Date,
  dateTo: Date,
  groupBy: CollectionReportGroupBy,
  filters: { branchId?: string; staffId?: string; method?: string; receivableType?: ReceivableType } = {},
): Promise<CollectionReportRow[]> => {
  const unit = DATE_TRUNC_UNIT[groupBy];
  const staffFilterSql = filters.staffId ? Prisma.sql`AND c."createdById" = ${filters.staffId}::uuid` : Prisma.empty;
  // Enum column compared as text to sidestep needing the literal Postgres
  // enum type name for an interpolated (bound) parameter — casting the
  // column instead of the parameter works the same and is simpler here.
  const methodFilterSql = filters.method ? Prisma.sql`AND c.method::text = ${filters.method}::text` : Prisma.empty;

  // `period` is computed once in a CTE and referenced by column name
  // afterward. Repeating date_trunc(${unit}, ...) inline in both the SELECT
  // list and every GROUPING SETS tuple looks equivalent, but each ${unit}
  // interpolation is its own bound parameter ($1, $6, $7, ...) — Postgres's
  // GROUP BY expression matching is syntactic, and two calls with different
  // parameter placeholders are not recognised as the same grouping
  // expression even when bound to an identical value at execution time,
  // which fails with "column must appear in the GROUP BY clause". A CTE
  // sidesteps this entirely: there's only one date_trunc call anywhere.
  const rows = await prisma.$queryRaw`
    WITH base AS (
      SELECT
        date_trunc(${unit}, c."paidAt") AS period,
        f."branchId" AS "branchId",
        c."createdById" AS "staffId",
        c.method::text AS method,
        c."accountId" AS "accountId",
        c.amount AS amount
      FROM "Collection" c
      JOIN "ReceivableFile" f ON f.id = c."fileId"
      WHERE c."cancelledAt" IS NULL
        AND c."paidAt" >= ${dateFrom}::date AND c."paidAt" <= ${dateTo}::date
        ${branchFilterSql(filters.branchId)} ${receivableTypeFilterSql(filters.receivableType)}
        ${staffFilterSql}
        ${methodFilterSql}
    )
    SELECT
      period,
      "branchId",
      "staffId",
      method,
      "accountId",
      CASE
        WHEN GROUPING("branchId") = 0 THEN 'BRANCH'
        WHEN GROUPING("staffId") = 0 THEN 'STAFF'
        WHEN GROUPING(method) = 0 THEN 'METHOD'
        WHEN GROUPING("accountId") = 0 THEN 'ACCOUNT'
        ELSE 'TOTAL'
      END AS dimension,
      COUNT(*) AS "collectionCount",
      COALESCE(SUM(amount), 0) AS "totalAmount"
    FROM base
    GROUP BY GROUPING SETS (
      (period, "branchId"),
      (period, "staffId"),
      (period, method),
      (period, "accountId"),
      (period)
    )
    ORDER BY period ASC
  `;

  const parsed = z.array(collectionReportRowSchema).parse(rows);
  return parsed.map((r) => ({
    period: r.period,
    branchId: r.branchId,
    staffId: r.staffId,
    method: r.method,
    accountId: r.accountId,
    dimension: r.dimension,
    collectionCount: Number(r.collectionCount),
    totalAmount: minorUnits(r.totalAmount),
  }));
};

// ══════════════════════════════════════════════════════════════════════
// Aging report — §30. Bucket ranges here are the CASE-expression mirror of
// packages/domain/src/aging/aging.ts's DEFAULT_AGING_BUCKETS. They must be
// kept in sync by hand: this query buckets millions of rows in the
// database rather than round-tripping every overdue installment through
// bucketFor() in application code, so it cannot call the pure function
// directly the way aging.service.ts does. If DEFAULT_AGING_BUCKETS ever
// changes, this CASE expression needs the same edit.
//
// `asOf` — "today" for every point-in-time query in this file — is passed
// in by the caller as the İstanbul calendar day (localDate.util.ts's
// istanbulDbDate), never Postgres's CURRENT_DATE: that follows the database
// session's TimeZone setting, which differs between deployments (UTC in the
// postgres image) and is a day behind İstanbul from 00:00 to 03:00.
// ══════════════════════════════════════════════════════════════════════
// Bound as the literal day "YYYY-MM-DD", not a Date: a timestamp parameter
// cast with ::date would pass through the session TimeZone again.
const sqlDay = (d: Date): string => d.toISOString().slice(0, 10);

// §8.1 Devreden Bakiye: the date an installment's open remainder is owed on
// — the date of the installment it was carried to, its own otherwise.
// Everything that measures lateness (aging buckets, days overdue, days
// until due) reads this; cohort figures ("due in the period", the monthly
// summary) keep the contractual dueDate.
const effectiveDueSql = Prisma.sql`COALESCE(i."carriedDueDate", i."dueDate")`;

// Cohort figures — "due in the period / month" and what was paid of it —
// across plan versions (vade değiştirme, borç azaltma). A superseded
// version counts only for what was PAID on it: its unpaid remainder lives on
// in the version that replaced it, which counts it at its new date. So past
// months keep the history they had; only the moved (or reduced) debt
// changes month. Use with the installment alias i; the plan alias is p.
const cohortPlanJoinSql = Prisma.sql`JOIN "InstallmentPlan" p ON p.id = i."planId"
  AND (p.status = 'ACTIVE' OR (p.status = 'SUPERSEDED' AND i."paidAmount" > 0))`;
const cohortAmountSql = Prisma.sql`CASE WHEN p.status = 'SUPERSEDED' THEN i."paidAmount" ELSE i.amount END`;

const agingBucketCaseSql = (asOf: Date) => Prisma.sql`
  CASE
    WHEN (${sqlDay(asOf)}::date - ${effectiveDueSql}) BETWEEN 1 AND 7 THEN 'EARLY'
    WHEN (${sqlDay(asOf)}::date - ${effectiveDueSql}) BETWEEN 8 AND 30 THEN 'FOLLOW_UP'
    WHEN (${sqlDay(asOf)}::date - ${effectiveDueSql}) BETWEEN 31 AND 60 THEN 'SERIOUS'
    WHEN (${sqlDay(asOf)}::date - ${effectiveDueSql}) BETWEEN 61 AND 90 THEN 'CRITICAL'
    ELSE 'LEGAL_CANDIDATE'
  END
`;

const agingReportRowSchema = z.object({
  branchId: z.string().uuid().nullable(),
  bucket: z.string().nullable(),
  fileCount: countSchema,
  installmentCount: countSchema,
  totalOverdueAmount: decimalLikeSchema,
});

export type AgingReportRow = {
  branchId: string | null;
  bucket: string | null;
  fileCount: number;
  installmentCount: number;
  totalOverdueAmount: string;
};

// §30 Gecikme Yaşlandırma Raporu — the spec's rows exactly: Vadesi
// Gelmemiş, 1–7, 8–30, 31–60, 61–90, 90+ Gün, each with Dosya Sayısı and
// Tutar, per branch; the branch subtotal (bucket null) is the overdue part
// only (Vadesi Gelmemiş is open but not late). Plans in force of ACTIVE
// files; open amount = amount − paid.
export const getAgingReport = async (asOf: Date, branchId?: string, receivableType?: ReceivableType): Promise<AgingReportRow[]> => {
  const rows = await prisma.$queryRaw`
    WITH open_inst AS (
      SELECT
        i.id AS "installmentId",
        f.id AS "fileId",
        f."branchId" AS "branchId",
        (i.amount - i."paidAmount") AS "openAmount",
        CASE WHEN i.status IN ('OVERDUE', 'PARTIAL_OVERDUE') THEN ${agingBucketCaseSql(asOf)} ELSE 'NOT_DUE' END AS bucket
      FROM "Installment" i
      JOIN "InstallmentPlan" p ON p.id = i."planId" AND p.status = 'ACTIVE'
      -- ACTIVE files only: a written-off file's open installments are not collectible.
      JOIN "ReceivableFile" f ON f.id = p."fileId" AND f.status = 'ACTIVE'
      WHERE i.status IN ('OVERDUE', 'PARTIAL_OVERDUE', 'PENDING', 'DUE_TODAY', 'PARTIAL')
        AND i.amount > i."paidAmount"
      ${branchFilterSql(branchId)} ${receivableTypeFilterSql(receivableType)}
    )
    SELECT
      "branchId",
      bucket,
      CASE WHEN GROUPING(bucket) = 1 THEN COUNT(DISTINCT "fileId") FILTER (WHERE bucket <> 'NOT_DUE') ELSE COUNT(DISTINCT "fileId") END AS "fileCount",
      CASE WHEN GROUPING(bucket) = 1 THEN COUNT(*) FILTER (WHERE bucket <> 'NOT_DUE') ELSE COUNT(*) END AS "installmentCount",
      CASE WHEN GROUPING(bucket) = 1 THEN COALESCE(SUM("openAmount") FILTER (WHERE bucket <> 'NOT_DUE'), 0) ELSE COALESCE(SUM("openAmount"), 0) END AS "totalOverdueAmount"
    FROM open_inst
    GROUP BY GROUPING SETS (("branchId", bucket), ("branchId"))
    ORDER BY "branchId" NULLS LAST, bucket
  `;

  const parsed = z.array(agingReportRowSchema).parse(rows);
  return parsed.map((r) => ({
    branchId: r.branchId,
    bucket: r.bucket,
    fileCount: Number(r.fileCount),
    installmentCount: Number(r.installmentCount),
    totalOverdueAmount: minorUnits(r.totalOverdueAmount),
  }));
};

// Drill-through per row (§30): the individual overdue installments behind
// one branch+bucket cell of the aggregate report above.
const agingDrillThroughRowSchema = z.object({
  installmentId: z.string().uuid(),
  fileId: z.string().uuid(),
  customerId: z.string().uuid(),
  customerName: z.string(),
  dueDate: z.coerce.date(),
  daysOverdue: countSchema,
  overdueAmount: decimalLikeSchema,
});

export type AgingDrillThroughRow = {
  installmentId: string;
  fileId: string;
  customerId: string;
  customerName: string;
  dueDate: Date;
  daysOverdue: number;
  overdueAmount: string;
};

export type AgingDrillThroughPage = {
  items: AgingDrillThroughRow[];
  total: number;
  page: number;
  pageSize: number;
};

// One page of the installments behind a bucket cell. Ordered by daysOverdue
// DESC with the installment id as a tiebreaker — many installments share a
// due date, and without a total order LIMIT/OFFSET could repeat or skip rows
// across pages. The count is a separate query (not COUNT(*) OVER ()) so a
// page past the end still reports the real total.
export const getAgingDrillThrough = async (
  asOf: Date,
  bucket: string,
  branchId: string | undefined,
  pagination: { page: number; pageSize: number },
  receivableType?: ReceivableType,
): Promise<AgingDrillThroughPage> => {
  const fromWhere = Prisma.sql`
    FROM "Installment" i
    JOIN "InstallmentPlan" p ON p.id = i."planId" AND p.status = 'ACTIVE'
    JOIN "ReceivableFile" f ON f.id = p."fileId" AND f.status = 'ACTIVE'
    JOIN "Customer" cu ON cu.id = f."customerId"
    WHERE i.status IN ('OVERDUE', 'PARTIAL_OVERDUE')
      AND ${agingBucketCaseSql(asOf)} = ${bucket}
      ${branchFilterSql(branchId)} ${receivableTypeFilterSql(receivableType)}
  `;
  const offset = (pagination.page - 1) * pagination.pageSize;

  const [rows, countRows] = await Promise.all([
    prisma.$queryRaw`
      SELECT
        i.id AS "installmentId",
        f.id AS "fileId",
        f."customerId" AS "customerId",
        cu."fullName" AS "customerName",
        ${effectiveDueSql} AS "dueDate",
        (${sqlDay(asOf)}::date - ${effectiveDueSql}) AS "daysOverdue",
        (i.amount - i."paidAmount") AS "overdueAmount"
      ${fromWhere}
      ORDER BY "daysOverdue" DESC, i.id
      LIMIT ${pagination.pageSize} OFFSET ${offset}
    `,
    prisma.$queryRaw`SELECT COUNT(*) AS "total" ${fromWhere}`,
  ]);

  const parsed = z.array(agingDrillThroughRowSchema).parse(rows);
  const [{ total }] = z.tuple([z.object({ total: countSchema })]).parse(countRows);
  return {
    items: parsed.map((r) => ({
      installmentId: r.installmentId,
      fileId: r.fileId,
      customerId: r.customerId,
      customerName: r.customerName,
      dueDate: r.dueDate,
      daysOverdue: Number(r.daysOverdue),
      overdueAmount: minorUnits(r.overdueAmount),
    })),
    total: Number(total),
    page: pagination.page,
    pageSize: pagination.pageSize,
  };
};

// ══════════════════════════════════════════════════════════════════════
// 30/60/90 cash flow projection — §31. Point-in-time (as of today), so no
// date range input. Already-overdue amounts fall into the 0-30 bucket
// (negative daysUntilDue <= 30) — standard cash-flow convention: overdue
// money is "due now", not excluded from the projection.
// ══════════════════════════════════════════════════════════════════════
const cashFlowRowSchema = z.object({
  branchId: z.string().uuid().nullable(),
  due0To30: decimalLikeSchema,
  due31To60: decimalLikeSchema,
  due61To90: decimalLikeSchema,
  due90Plus: decimalLikeSchema,
  totalDue: decimalLikeSchema,
});

export type CashFlowRow = {
  branchId: string | null;
  due0To30: string;
  due31To60: string;
  due61To90: string;
  due90Plus: string;
  totalDue: string;
};

export const getCashFlowProjection = async (asOf: Date, branchId?: string, receivableType?: ReceivableType): Promise<CashFlowRow[]> => {
  const rows = await prisma.$queryRaw`
    WITH upcoming AS (
      SELECT
        f."branchId" AS "branchId",
        (${effectiveDueSql} - ${sqlDay(asOf)}::date) AS "daysUntilDue",
        (i.amount - i."paidAmount") AS "dueAmount"
      FROM "Installment" i
      JOIN "InstallmentPlan" p ON p.id = i."planId" AND p.status = 'ACTIVE'
      JOIN "ReceivableFile" f ON f.id = p."fileId" AND f.status = 'ACTIVE'
      WHERE i.status IN ('PENDING', 'DUE_TODAY', 'PARTIAL', 'OVERDUE', 'PARTIAL_OVERDUE')
      ${branchFilterSql(branchId)} ${receivableTypeFilterSql(receivableType)}
    )
    SELECT
      "branchId",
      COALESCE(SUM("dueAmount") FILTER (WHERE "daysUntilDue" <= 30), 0) AS "due0To30",
      COALESCE(SUM("dueAmount") FILTER (WHERE "daysUntilDue" > 30 AND "daysUntilDue" <= 60), 0) AS "due31To60",
      COALESCE(SUM("dueAmount") FILTER (WHERE "daysUntilDue" > 60 AND "daysUntilDue" <= 90), 0) AS "due61To90",
      COALESCE(SUM("dueAmount") FILTER (WHERE "daysUntilDue" > 90), 0) AS "due90Plus",
      COALESCE(SUM("dueAmount"), 0) AS "totalDue"
    FROM upcoming
    GROUP BY GROUPING SETS (("branchId"), ())
    ORDER BY "branchId" NULLS LAST
  `;

  const parsed = z.array(cashFlowRowSchema).parse(rows);
  return parsed.map((r) => ({
    branchId: r.branchId,
    due0To30: minorUnits(r.due0To30),
    due31To60: minorUnits(r.due31To60),
    due61To90: minorUnits(r.due61To90),
    due90Plus: minorUnits(r.due90Plus),
    totalDue: minorUnits(r.totalDue),
  }));
};

// ══════════════════════════════════════════════════════════════════════
// Staff performance — §33, KPI = collected ÷ due. "due" is read as: the
// installment amount that became due (dueDate in range) on files assigned
// to that staff member — their portfolio's workload for the period.
// "collected" is what they personally posted (Collection.createdById) in
// the same window. Neither definition is spelled out in ARCHITECTURE.md
// (§33 gives only the ratio, not its operands), so this is a documented
// choice, not a literal spec quote.
//
// due/collected are unioned as separate tagged rows rather than joined —
// summing two independently-aggregated facts through a join key would
// require pre-aggregating each side to one row per staff first anyway
// (the same fan-out trap noted above); UNION ALL + one outer SUM avoids it
// without an extra CTE per side.
// ══════════════════════════════════════════════════════════════════════
const staffPerformanceRowSchema = z.object({
  staffId: z.string().uuid(),
  staffName: z.string(),
  branchId: z.string().uuid().nullable(),
  dueAmount: decimalLikeSchema,
  collectedAmount: decimalLikeSchema,
  assignedFileCount: countSchema,
  interactionCount: countSchema,
  promisesTaken: countSchema,
  promisesKept: countSchema,
  promisesBroken: countSchema,
  recoveredFileCount: countSchema,
});

export type StaffPerformanceRow = {
  staffId: string;
  staffName: string;
  branchId: string | null;
  dueAmount: string;
  collectedAmount: string;
  // number, not bigint — a ratio/percentage, not money (§4.1 only binds
  // currency to bigint minor units). null when dueAmount is zero (no
  // portfolio workload to measure against, not a 0% or 100% score).
  // §33 Ana KPI: Tahsil Edilen / Vadesi Gelen Alacak.
  kpi: number | null;
  // §33 — Atanan Dosya (ACTIVE files assigned now), Yapılan Görüşme
  // (interactions logged in the period), Alınan / Tutulan / Tutulmayan
  // Ödeme Sözü (owned; taken = Görüşme Tarihi in the period, kept/broken =
  // Söz Tarihi in the period and judged KEPT / BROKEN), Gecikmeden
  // Kurtarılan Dosya (assigned files that got an automatic overdue task in
  // the period — they fell behind — and now owe nothing overdue).
  assignedFileCount: number;
  interactionCount: number;
  promisesTaken: number;
  promisesKept: number;
  promisesBroken: number;
  recoveredFileCount: number;
};

// İstanbul calendar days [dateFrom, dateTo] as instants, for timestamp columns.
const istanbulDayBounds = (dateFrom: Date, dateTo: Date): { from: Date; to: Date } => ({
  from: new Date(Date.UTC(dateFrom.getUTCFullYear(), dateFrom.getUTCMonth(), dateFrom.getUTCDate()) - 3 * 3_600_000),
  to: new Date(Date.UTC(dateTo.getUTCFullYear(), dateTo.getUTCMonth(), dateTo.getUTCDate() + 1) - 3 * 3_600_000),
});

export const getStaffPerformance = async (
  dateFrom: Date,
  dateTo: Date,
  branchId?: string,
  receivableType?: ReceivableType,
): Promise<StaffPerformanceRow[]> => {
  const { from, to } = istanbulDayBounds(dateFrom, dateTo);
  const typeSql = receivableTypeFilterSql(receivableType);
  const rows = await prisma.$queryRaw`
    WITH activity AS (
      SELECT f."assignedUserId" AS "staffId", ${cohortAmountSql} AS "dueAmount", NULL::numeric AS "collectedAmount"
      FROM "Installment" i
      ${cohortPlanJoinSql}
      JOIN "ReceivableFile" f ON f.id = p."fileId"
      WHERE i."dueDate" >= ${dateFrom}::date AND i."dueDate" <= ${dateTo}::date
        AND i.status != 'CANCELLED'
        AND f."assignedUserId" IS NOT NULL
        ${branchFilterSql(branchId)} ${typeSql}
      UNION ALL
      SELECT c."createdById" AS "staffId", NULL::numeric AS "dueAmount", c.amount AS "collectedAmount"
      FROM "Collection" c
      JOIN "ReceivableFile" f ON f.id = c."fileId"
      WHERE c."cancelledAt" IS NULL
        AND c."paidAt" >= ${dateFrom}::date AND c."paidAt" <= ${dateTo}::date
        ${branchFilterSql(branchId)} ${typeSql}
    ),
    staff_money AS (
      SELECT "staffId", COALESCE(SUM("dueAmount"), 0) AS "dueAmount", COALESCE(SUM("collectedAmount"), 0) AS "collectedAmount"
      FROM activity GROUP BY "staffId"
    ),
    assigned AS (
      SELECT f."assignedUserId" AS "staffId", COUNT(*) AS n
      FROM "ReceivableFile" f
      WHERE f.status = 'ACTIVE' AND f."assignedUserId" IS NOT NULL ${branchFilterSql(branchId)} ${typeSql}
      GROUP BY f."assignedUserId"
    ),
    talks AS (
      SELECT it."userId" AS "staffId", COUNT(*) AS n
      FROM "Interaction" it
      JOIN "Customer" cu ON cu.id = it."customerId"
      LEFT JOIN "ReceivableFile" f ON f.id = it."fileId"
      WHERE it."occurredAt" >= ${from} AND it."occurredAt" < ${to}
        ${branchId ? Prisma.sql`AND COALESCE(f."branchId", cu."branchId") = ${branchId}::uuid` : Prisma.empty}
        ${typeSql}
      GROUP BY it."userId"
    ),
    promises AS (
      SELECT pm."ownerId" AS "staffId",
        COUNT(*) FILTER (WHERE pm."interviewAt" BETWEEN ${dateFrom}::date AND ${dateTo}::date) AS taken,
        COUNT(*) FILTER (WHERE pm.status = 'KEPT' AND pm."promisedAt" BETWEEN ${dateFrom}::date AND ${dateTo}::date) AS kept,
        COUNT(*) FILTER (WHERE pm.status = 'BROKEN' AND pm."promisedAt" BETWEEN ${dateFrom}::date AND ${dateTo}::date) AS broken
      FROM "PaymentPromise" pm
      JOIN "Customer" cu ON cu.id = pm."customerId"
      LEFT JOIN "ReceivableFile" f ON f.id = pm."fileId"
      WHERE TRUE
        ${branchId ? Prisma.sql`AND COALESCE(f."branchId", cu."branchId") = ${branchId}::uuid` : Prisma.empty}
        ${typeSql}
      GROUP BY pm."ownerId"
    ),
    recovered AS (
      SELECT f."assignedUserId" AS "staffId", COUNT(DISTINCT f.id) AS n
      FROM "ReceivableFile" f
      WHERE f."assignedUserId" IS NOT NULL
        AND f.status IN ('ACTIVE', 'COMPLETED')
        ${branchFilterSql(branchId)} ${typeSql}
        AND EXISTS (
          SELECT 1 FROM "CollectionTask" t
          WHERE t."fileId" = f.id AND t."autoCreated" AND t.type = 'OVERDUE_CALL'
            AND t."dueDate" BETWEEN ${dateFrom}::date AND ${dateTo}::date
        )
        AND NOT EXISTS (
          SELECT 1 FROM "InstallmentPlan" p JOIN "Installment" i ON i."planId" = p.id
          WHERE p."fileId" = f.id AND p.status = 'ACTIVE' AND i.status IN ('OVERDUE', 'PARTIAL_OVERDUE')
        )
      GROUP BY f."assignedUserId"
    ),
    staff AS (
      SELECT "staffId" FROM staff_money UNION SELECT "staffId" FROM assigned UNION SELECT "staffId" FROM talks
      UNION SELECT "staffId" FROM promises UNION SELECT "staffId" FROM recovered
    )
    SELECT
      s."staffId",
      u."fullName" AS "staffName",
      u."branchId" AS "branchId",
      COALESCE(m."dueAmount", 0) AS "dueAmount",
      COALESCE(m."collectedAmount", 0) AS "collectedAmount",
      COALESCE(a.n, 0) AS "assignedFileCount",
      COALESCE(t.n, 0) AS "interactionCount",
      COALESCE(pr.taken, 0) AS "promisesTaken",
      COALESCE(pr.kept, 0) AS "promisesKept",
      COALESCE(pr.broken, 0) AS "promisesBroken",
      COALESCE(r.n, 0) AS "recoveredFileCount"
    FROM staff s
    JOIN "User" u ON u.id = s."staffId"
    LEFT JOIN staff_money m ON m."staffId" = s."staffId"
    LEFT JOIN assigned a ON a."staffId" = s."staffId"
    LEFT JOIN talks t ON t."staffId" = s."staffId"
    LEFT JOIN promises pr ON pr."staffId" = s."staffId"
    LEFT JOIN recovered r ON r."staffId" = s."staffId"
    -- a branch report lists that branch's people (and anyone with activity in it)
    ${branchId ? Prisma.sql`WHERE u."branchId" = ${branchId}::uuid OR m."staffId" IS NOT NULL` : Prisma.empty}
    ORDER BY "collectedAmount" DESC
  `;

  const parsed = z.array(staffPerformanceRowSchema).parse(rows);
  return parsed.map((r) => {
    const dueMinor = decimalToMinorUnits(r.dueAmount);
    const collectedMinor = decimalToMinorUnits(r.collectedAmount);
    return {
      staffId: r.staffId,
      staffName: r.staffName,
      branchId: r.branchId,
      dueAmount: dueMinor.toString(),
      collectedAmount: collectedMinor.toString(),
      kpi: dueMinor > 0n ? Number(collectedMinor) / Number(dueMinor) : null,
      assignedFileCount: Number(r.assignedFileCount),
      interactionCount: Number(r.interactionCount),
      promisesTaken: Number(r.promisesTaken),
      promisesKept: Number(r.promisesKept),
      promisesBroken: Number(r.promisesBroken),
      recoveredFileCount: Number(r.recoveredFileCount),
    };
  });
};

// ══════════════════════════════════════════════════════════════════════
// §32 Şube Performansı — per branch and in total (GROUPING SETS):
//   Vadesi Gelen       installments due in the period (cohort: plan in force
//                      of live files + what was paid on superseded versions),
//   Tahsil Edilen      cash collected in the period (non-cancelled),
//   Tahsilat Oranı     Tahsil Edilen / Vadesi Gelen (§33's main KPI, the
//                      same rule as the staff report),
//   Gecikmiş Alacak    overdue open balance (ACTIVE files / plans),
//   30+ Gün Gecikmiş   of it, more than 30 days late (effective due date),
//   Hukuki Takip       open balance of files in legal follow-up,
//   Yapılandırılmış Borç open balance on restructured plan versions
//                      (Yapılandırma is phase 2, §42: 0 until it exists).
// Per-file facts first, then rolled up (no fan-out).
// ══════════════════════════════════════════════════════════════════════
const branchPerformanceRowSchema = z.object({
  branchId: z.string().uuid().nullable(),
  dueAmount: decimalLikeSchema,
  collectedAmount: decimalLikeSchema,
  overdueAmount: decimalLikeSchema,
  overdue30PlusAmount: decimalLikeSchema,
  legalAmount: decimalLikeSchema,
  restructuredAmount: decimalLikeSchema,
});

export type BranchPerformanceRow = {
  branchId: string | null;
  dueAmount: string;
  collectedAmount: string;
  collectionRate: number | null;
  overdueAmount: string;
  overdue30PlusAmount: string;
  legalAmount: string;
  restructuredAmount: string;
};

export const getBranchPerformance = async (
  dateFrom: Date,
  dateTo: Date,
  asOf: Date,
  branchId?: string,
  receivableType?: ReceivableType,
): Promise<BranchPerformanceRow[]> => {
  const rows = await prisma.$queryRaw`
    WITH due AS (
      SELECT f."branchId", SUM(${cohortAmountSql}) AS amount
      FROM "Installment" i
      ${cohortPlanJoinSql}
      JOIN "ReceivableFile" f ON f.id = p."fileId" AND f.status NOT IN ('DRAFT', 'CANCELLED')
      WHERE i."dueDate" BETWEEN ${dateFrom}::date AND ${dateTo}::date AND i.status <> 'CANCELLED'
        ${branchFilterSql(branchId)} ${receivableTypeFilterSql(receivableType)}
      GROUP BY f."branchId"
    ),
    cash AS (
      SELECT f."branchId", SUM(c.amount) AS amount
      FROM "Collection" c
      JOIN "ReceivableFile" f ON f.id = c."fileId"
      WHERE c."cancelledAt" IS NULL AND c."paidAt" BETWEEN ${dateFrom}::date AND ${dateTo}::date
        ${branchFilterSql(branchId)} ${receivableTypeFilterSql(receivableType)}
      GROUP BY f."branchId"
    ),
    open_bal AS (
      SELECT
        f."branchId",
        SUM(i.amount - i."paidAmount") FILTER (WHERE i.status IN ('OVERDUE', 'PARTIAL_OVERDUE')) AS overdue,
        SUM(i.amount - i."paidAmount") FILTER (
          WHERE i.status IN ('OVERDUE', 'PARTIAL_OVERDUE') AND (${sqlDay(asOf)}::date - ${effectiveDueSql}) > 30
        ) AS overdue30,
        SUM(i.amount - i."paidAmount") FILTER (WHERE f."legalStatus" IN ('TRANSFERRED', 'IN_PROCEEDINGS') AND i.status <> 'CANCELLED') AS legal,
        SUM(i.amount - i."paidAmount") FILTER (WHERE p."changeKind" = 'RESTRUCTURE' AND i.status <> 'CANCELLED') AS restructured
      FROM "Installment" i
      JOIN "InstallmentPlan" p ON p.id = i."planId" AND p.status = 'ACTIVE'
      JOIN "ReceivableFile" f ON f.id = p."fileId" AND f.status = 'ACTIVE'
      WHERE TRUE ${branchFilterSql(branchId)} ${receivableTypeFilterSql(receivableType)}
      GROUP BY f."branchId"
    ),
    per_branch AS (
      SELECT b.id AS "branchId",
        COALESCE(d.amount, 0) AS due, COALESCE(c.amount, 0) AS cash,
        COALESCE(o.overdue, 0) AS overdue, COALESCE(o.overdue30, 0) AS overdue30,
        COALESCE(o.legal, 0) AS legal, COALESCE(o.restructured, 0) AS restructured
      FROM "Branch" b
      LEFT JOIN due d ON d."branchId" = b.id
      LEFT JOIN cash c ON c."branchId" = b.id
      LEFT JOIN open_bal o ON o."branchId" = b.id
      WHERE (d."branchId" IS NOT NULL OR c."branchId" IS NOT NULL OR o."branchId" IS NOT NULL)
        ${branchId ? Prisma.sql`AND b.id = ${branchId}::uuid` : Prisma.empty}
    )
    SELECT "branchId",
      SUM(due) AS "dueAmount", SUM(cash) AS "collectedAmount", SUM(overdue) AS "overdueAmount",
      SUM(overdue30) AS "overdue30PlusAmount", SUM(legal) AS "legalAmount", SUM(restructured) AS "restructuredAmount"
    FROM per_branch
    GROUP BY GROUPING SETS (("branchId"), ())
    ORDER BY GROUPING("branchId"), "branchId"
  `;
  return z
    .array(branchPerformanceRowSchema)
    .parse(rows)
    .map((r) => {
      const due = decimalToMinorUnits(r.dueAmount);
      const collected = decimalToMinorUnits(r.collectedAmount);
      return {
        branchId: r.branchId,
        dueAmount: due.toString(),
        collectedAmount: collected.toString(),
        collectionRate: due > 0n ? Number(collected) / Number(due) : null,
        overdueAmount: minorUnits(r.overdueAmount),
        overdue30PlusAmount: minorUnits(r.overdue30PlusAmount),
        legalAmount: minorUnits(r.legalAmount),
        restructuredAmount: minorUnits(r.restructuredAmount),
      };
    });
};

// ══════════════════════════════════════════════════════════════════════
// §20 gecikme sınıfları — the overdue installments of ACTIVE files / plans,
// each placed in its class by days past the effective due date (§8.1). The
// classes come from Sistem Ayarları (AgingClass[]), turned into one CASE
// expression so the database classifies. Shared by the Gecikmiş Alacaklar
// screen, the OVERDUE_CLASSES report and the Hukuki Takip Adayları list.
// ══════════════════════════════════════════════════════════════════════
export type AgingClassInput = { code: string; minDays: number; maxDays: number | null };

export const agingClassCaseSql = (asOf: Date, classes: readonly AgingClassInput[]): Prisma.Sql => {
  const days = Prisma.sql`(${sqlDay(asOf)}::date - ${effectiveDueSql})`;
  const whens = classes.map((c) =>
    c.maxDays === null
      ? Prisma.sql`WHEN ${days} >= ${c.minDays} THEN ${c.code}`
      : Prisma.sql`WHEN ${days} BETWEEN ${c.minDays} AND ${c.maxDays} THEN ${c.code}`,
  );
  return Prisma.sql`CASE ${Prisma.join(whens, ' ')} ELSE NULL END`;
};

export type OverdueScope = { branchId?: string | undefined; staffId?: string | undefined; receivableType?: ReceivableType | undefined };
export const overdueScopeSql = (scope: OverdueScope): Prisma.Sql =>
  Prisma.sql`${branchFilterSql(scope.branchId)} ${receivableTypeFilterSql(scope.receivableType)} ${
    scope.staffId ? Prisma.sql`AND f."assignedUserId" = ${scope.staffId}::uuid` : Prisma.empty
  }`;

const overdueClassRowSchema = z.object({ code: z.string().nullable(), fileCount: countSchema, installmentCount: countSchema, amount: decimalLikeSchema });

export type OverdueClassRow = { code: string | null; rangeLabel: string | null; fileCount: number; installmentCount: number; amount: string };

export const getOverdueClasses = async (asOf: Date, classes: readonly AgingClassInput[], scope: OverdueScope = {}): Promise<OverdueClassRow[]> => {
  const rows = z.array(overdueClassRowSchema).parse(
    await prisma.$queryRaw`
      WITH od AS (
        SELECT f.id AS "fileId", (i.amount - i."paidAmount") AS amount, ${agingClassCaseSql(asOf, classes)} AS code
        FROM "Installment" i
        JOIN "InstallmentPlan" p ON p.id = i."planId" AND p.status = 'ACTIVE'
        JOIN "ReceivableFile" f ON f.id = p."fileId" AND f.status = 'ACTIVE'
        WHERE i.status IN ('OVERDUE', 'PARTIAL_OVERDUE') ${overdueScopeSql(scope)}
      )
      SELECT code, COUNT(DISTINCT "fileId") AS "fileCount", COUNT(*) AS "installmentCount", COALESCE(SUM(amount), 0) AS amount
      FROM od WHERE code IS NOT NULL
      GROUP BY GROUPING SETS ((code), ())
    `,
  );
  const range = (c: AgingClassInput): string => (c.maxDays === null ? `${c.minDays - 1}+ gün` : `${c.minDays}–${c.maxDays} gün`);
  // Every class, in order, zero-filled; then the total.
  return [
    ...classes.map((c) => {
      const r = rows.find((x) => x.code === c.code);
      return { code: c.code, rangeLabel: range(c), fileCount: Number(r?.fileCount ?? 0), installmentCount: Number(r?.installmentCount ?? 0), amount: minorUnits(r?.amount ?? new Prisma.Decimal(0)) };
    }),
    (() => {
      const t = rows.find((x) => x.code === null);
      return { code: null, rangeLabel: null, fileCount: Number(t?.fileCount ?? 0), installmentCount: Number(t?.installmentCount ?? 0), amount: minorUnits(t?.amount ?? new Prisma.Decimal(0)) };
    })(),
  ];
};

// ══════════════════════════════════════════════════════════════════════
// Dashboard KPIs — §4, "10 indicators, 6 filters". ARCHITECTURE.md's §4
// heading is "Core invariants", not this table — like other §-references in
// the reporting table, it points at the original client spec's numbering,
// which isn't reproduced verbatim here. The 10 indicators below are this
// implementation's reasoned choice, built from what the schema actually
// tracks (files, installments, collections, tasks, promises, risk).
//
// Every indicator is its own scalar subquery against one shared, filtered
// `scoped_files` CTE, rather than one big join-and-GROUP-BY. A single join
// chain (files -> installments -> collections -> tasks -> promises) would
// fan out at every one-to-many edge and silently multiply unrelated sums —
// the same trap noted on getFinancialSummary above, just worse with five
// child tables instead of two. Ten independent subqueries cost more
// planning time but each is trivially correct on its own, which matters
// more for a dashboard callers will screenshot and dispute if it's wrong.
// ══════════════════════════════════════════════════════════════════════
const dashboardKpiRowSchema = z.object({
  k: z.string(),
  totalFileCount: countSchema,
  activeFileCount: countSchema,
  overdueFileCount: countSchema,
  overdueCustomerCount: countSchema,
  totalOutstandingBalance: decimalLikeSchema,
  notYetDueAmount: decimalLikeSchema,
  totalOverdueAmount: decimalLikeSchema,
  totalCollectedToday: decimalLikeSchema,
  totalCollectedInPeriod: decimalLikeSchema,
  dueInPeriod: decimalLikeSchema,
  paidOfDueInPeriod: decimalLikeSchema,
  openTaskCount: countSchema,
  pendingPromiseCount: countSchema,
  brokenPromiseCount: countSchema,
  todayPromiseCount: countSchema,
  dueTodayAmount: decimalLikeSchema,
  legalFollowUpAmount: decimalLikeSchema,
  atRiskAmount: decimalLikeSchema,
  highRiskCustomerCount: countSchema,
  averageRiskScore: decimalLikeSchema,
});

// Raw figures per grouping key: 'ALL' (combined) and each ReceivableType.
// The service derives ratios (collectionRateBps).
export type DashboardKpiRaw = {
  totalFileCount: number;
  activeFileCount: number;
  overdueFileCount: number;
  overdueCustomerCount: number;
  totalOutstandingBalance: bigint;
  notYetDueAmount: bigint;
  totalOverdueAmount: bigint;
  totalCollectedToday: bigint;
  totalCollectedInPeriod: bigint;
  dueInPeriod: bigint;
  paidOfDueInPeriod: bigint;
  openTaskCount: number;
  pendingPromiseCount: number;
  brokenPromiseCount: number;
  todayPromiseCount: number;
  dueTodayAmount: bigint;
  legalFollowUpAmount: bigint;
  atRiskAmount: bigint;
  highRiskCustomerCount: number;
  averageRiskScore: number;
};

export type DashboardKpiFilters = {
  branchId?: string;
  staffId?: string;
  riskLevel?: string;
  fileStatus?: string;
  receivableType?: ReceivableType;
  // §4 Risk Altındaki Alacak: overdue at least this many days (the start of
  // the §20 "Yüksek Risk" class, from Sistem Ayarları).
  atRiskFromDays?: number;
};

const ZERO_KPIS: DashboardKpiRaw = {
  totalFileCount: 0,
  activeFileCount: 0,
  overdueFileCount: 0,
  overdueCustomerCount: 0,
  totalOutstandingBalance: 0n,
  notYetDueAmount: 0n,
  totalOverdueAmount: 0n,
  totalCollectedToday: 0n,
  totalCollectedInPeriod: 0n,
  dueInPeriod: 0n,
  paidOfDueInPeriod: 0n,
  openTaskCount: 0,
  pendingPromiseCount: 0,
  brokenPromiseCount: 0,
  todayPromiseCount: 0,
  dueTodayAmount: 0n,
  legalFollowUpAmount: 0n,
  atRiskAmount: 0n,
  highRiskCustomerCount: 0,
  averageRiskScore: 0,
};

// §4 dashboard KPIs, combined AND per Alacak Türü, in ONE statement: the
// per-file facts are pre-aggregated in their own CTEs (joining child tables
// straight onto files would fan out and multiply sums), then rolled up with
// GROUPING SETS ((type), ()) — the 'ALL' row and one row per type come from
// the same snapshot, so the money and file figures of the types add up to
// the combined ones exactly.
//   - Open / overdue / not-yet-due: ACTIVE files, ACTIVE plan versions.
//   - Tahsil Edilecek / Edilen oranı: installments due in the period on
//     the plan in force of live files, plus what was paid on superseded
//     versions due then (the executive summary's dueInPeriod definition).
//   - Promises: bekleyen (PENDING) and tutulmayan (BROKEN, Söz Tarihi in
//     the period) of the scoped customers; per type by the promise's file.
//   - Risk: per customer; per type over the customers with a file of it.
// receivableType narrows the scope itself (files, and promises to that
// type's files).
export const getDashboardKpis = async (
  asOf: Date,
  dateFrom: Date,
  dateTo: Date,
  filters: DashboardKpiFilters = {},
): Promise<{ combined: DashboardKpiRaw; byType: Record<ReceivableType, DashboardKpiRaw> }> => {
  const staffFilterSql = filters.staffId ? Prisma.sql`AND f."assignedUserId" = ${filters.staffId}::uuid` : Prisma.empty;
  const riskFilterSql = filters.riskLevel ? Prisma.sql`AND cu."riskLevel"::text = ${filters.riskLevel}::text` : Prisma.empty;
  const fileStatusFilterSql = filters.fileStatus ? Prisma.sql`AND f.status::text = ${filters.fileStatus}::text` : Prisma.empty;
  const typeFilterSql = receivableTypeFilterSql(filters.receivableType);
  const promiseTypeSql = filters.receivableType ? Prisma.sql`AND sf.type::text = ${filters.receivableType}::text` : Prisma.empty;

  const rows = await prisma.$queryRaw`
    WITH scoped_files AS (
      SELECT f.id, f."customerId", f.status, f.type, f."legalStatus"
      FROM "ReceivableFile" f
      JOIN "Customer" cu ON cu.id = f."customerId"
      WHERE 1 = 1
        ${branchFilterSql(filters.branchId)}
        ${staffFilterSql}
        ${riskFilterSql}
        ${fileStatusFilterSql}
        ${typeFilterSql}
    ),
    scoped_customers AS (
      SELECT DISTINCT "customerId" FROM scoped_files
    ),
    installment_agg AS (
      SELECT
        p."fileId" AS "fileId",
        SUM(i.amount - i."paidAmount") AS outstanding,
        SUM(i.amount - i."paidAmount") FILTER (WHERE i.status IN ('OVERDUE', 'PARTIAL_OVERDUE')) AS overdue,
        SUM(i.amount - i."paidAmount") FILTER (WHERE i.status NOT IN ('OVERDUE', 'PARTIAL_OVERDUE')) AS "notYetDue",
        COUNT(*) FILTER (WHERE i.status IN ('OVERDUE', 'PARTIAL_OVERDUE')) AS "overdueInstallmentCount",
        -- §4 Bugün Vadesi Gelen: still owed today, by effective due date (§8.1).
        SUM(i.amount - i."paidAmount") FILTER (WHERE i.status <> 'CANCELLED' AND ${effectiveDueSql} = ${sqlDay(asOf)}::date) AS "dueToday",
        -- §4 Risk Altındaki Alacak: overdue from the §20 risk class on.
        SUM(i.amount - i."paidAmount") FILTER (
          WHERE i.status IN ('OVERDUE', 'PARTIAL_OVERDUE') AND (${sqlDay(asOf)}::date - ${effectiveDueSql}) >= ${filters.atRiskFromDays ?? 31}
        ) AS "atRisk",
        SUM(i.amount) FILTER (WHERE i."dueDate" BETWEEN ${dateFrom}::date AND ${dateTo}::date) AS due,
        SUM(i."paidAmount") FILTER (WHERE i."dueDate" BETWEEN ${dateFrom}::date AND ${dateTo}::date) AS paid
      FROM "InstallmentPlan" p
      JOIN "Installment" i ON i."planId" = p.id
      WHERE p.status = 'ACTIVE'
      GROUP BY p."fileId"
    ),
    superseded_agg AS (
      SELECT p."fileId" AS "fileId", SUM(i."paidAmount") AS paid
      FROM "Installment" i
      JOIN "InstallmentPlan" p ON p.id = i."planId" AND p.status = 'SUPERSEDED'
      WHERE i."dueDate" BETWEEN ${dateFrom}::date AND ${dateTo}::date AND i.status <> 'CANCELLED'
      GROUP BY p."fileId"
    ),
    collection_agg AS (
      SELECT
        c."fileId" AS "fileId",
        SUM(c.amount) FILTER (WHERE c."paidAt" = ${sqlDay(asOf)}::date) AS "collectedToday",
        SUM(c.amount) FILTER (WHERE c."paidAt" >= ${dateFrom}::date AND c."paidAt" <= ${dateTo}::date) AS "collectedInPeriod"
      FROM "Collection" c
      WHERE c."cancelledAt" IS NULL
      GROUP BY c."fileId"
    ),
    task_agg AS (
      SELECT t."fileId" AS "fileId", COUNT(*) AS "openCount"
      FROM "CollectionTask" t
      WHERE t.status IN ('OPEN', 'IN_PROGRESS')
      GROUP BY t."fileId"
    ),
    file_facts AS (
      SELECT
        sf.id, sf."customerId", sf.type,
        sf.status = 'ACTIVE' AS "isActive",
        sf.status NOT IN ('DRAFT', 'CANCELLED') AS "isLive",
        COALESCE(ia."overdueInstallmentCount", 0) AS "overdueInstallmentCount",
        COALESCE(ia.outstanding, 0) AS outstanding,
        COALESCE(ia.overdue, 0) AS overdue,
        COALESCE(ia."notYetDue", 0) AS "notYetDue",
        COALESCE(ia."dueToday", 0) AS "dueToday",
        COALESCE(ia."atRisk", 0) AS "atRisk",
        sf."legalStatus" IN ('TRANSFERRED', 'IN_PROCEEDINGS') AS "inLegal",
        COALESCE(ia.due, 0) + COALESCE(sa.paid, 0) AS due,
        COALESCE(ia.paid, 0) + COALESCE(sa.paid, 0) AS paid,
        COALESCE(ca."collectedToday", 0) AS "collectedToday",
        COALESCE(ca."collectedInPeriod", 0) AS "collectedInPeriod",
        COALESCE(ta."openCount", 0) AS "openCount"
      FROM scoped_files sf
      LEFT JOIN installment_agg ia ON ia."fileId" = sf.id
      LEFT JOIN superseded_agg sa ON sa."fileId" = sf.id
      LEFT JOIN collection_agg ca ON ca."fileId" = sf.id
      LEFT JOIN task_agg ta ON ta."fileId" = sf.id
    ),
    file_part AS (
      SELECT
        CASE WHEN GROUPING(ff.type) = 1 THEN 'ALL' ELSE ff.type::text END AS k,
        COUNT(*) AS "totalFileCount",
        COUNT(*) FILTER (WHERE ff."isActive") AS "activeFileCount",
        COUNT(*) FILTER (WHERE ff."isActive" AND ff."overdueInstallmentCount" > 0) AS "overdueFileCount",
        COUNT(DISTINCT ff."customerId") FILTER (WHERE ff."isActive" AND ff."overdueInstallmentCount" > 0) AS "overdueCustomerCount",
        COALESCE(SUM(ff.outstanding) FILTER (WHERE ff."isActive"), 0) AS "totalOutstandingBalance",
        COALESCE(SUM(ff."notYetDue") FILTER (WHERE ff."isActive"), 0) AS "notYetDueAmount",
        COALESCE(SUM(ff.overdue) FILTER (WHERE ff."isActive"), 0) AS "totalOverdueAmount",
        COALESCE(SUM(ff."collectedToday"), 0) AS "totalCollectedToday",
        COALESCE(SUM(ff."collectedInPeriod"), 0) AS "totalCollectedInPeriod",
        COALESCE(SUM(ff.due) FILTER (WHERE ff."isLive"), 0) AS "dueInPeriod",
        COALESCE(SUM(ff.paid) FILTER (WHERE ff."isLive"), 0) AS "paidOfDueInPeriod",
        COALESCE(SUM(ff."openCount"), 0) AS "openTaskCount",
        COALESCE(SUM(ff."dueToday") FILTER (WHERE ff."isActive"), 0) AS "dueTodayAmount",
        COALESCE(SUM(ff."atRisk") FILTER (WHERE ff."isActive"), 0) AS "atRiskAmount",
        COALESCE(SUM(ff.outstanding) FILTER (WHERE ff."isActive" AND ff."inLegal"), 0) AS "legalFollowUpAmount"
      FROM file_facts ff
      GROUP BY GROUPING SETS ((ff.type), ())
    ),
    promise_rows AS (
      SELECT pm.status, pm."promisedAt", sf.type AS ftype
      FROM "PaymentPromise" pm
      LEFT JOIN scoped_files sf ON sf.id = pm."fileId"
      WHERE pm."customerId" IN (SELECT "customerId" FROM scoped_customers)
        ${promiseTypeSql}
    ),
    promise_part AS (
      SELECT
        CASE WHEN GROUPING(pr.ftype) = 1 THEN 'ALL' ELSE COALESCE(pr.ftype::text, 'NONE') END AS k,
        COUNT(*) FILTER (WHERE pr.status = 'PENDING') AS pending,
        COUNT(*) FILTER (WHERE pr.status = 'BROKEN' AND pr."promisedAt" BETWEEN ${dateFrom}::date AND ${dateTo}::date) AS broken,
        COUNT(*) FILTER (WHERE pr.status = 'PENDING' AND pr."promisedAt" = ${sqlDay(asOf)}::date) AS today
      FROM promise_rows pr
      GROUP BY GROUPING SETS ((pr.ftype), ())
    ),
    risk_part AS (
      SELECT 'ALL' AS k,
        COUNT(*) FILTER (WHERE cu."riskLevel" IN ('HIGH', 'VERY_HIGH')) AS high,
        COALESCE(AVG(cu."riskScore"), 0) AS avg
      FROM scoped_customers sc JOIN "Customer" cu ON cu.id = sc."customerId"
      UNION ALL
      SELECT ct.type::text,
        COUNT(*) FILTER (WHERE cu."riskLevel" IN ('HIGH', 'VERY_HIGH')),
        COALESCE(AVG(cu."riskScore"), 0)
      FROM (SELECT DISTINCT "customerId", type FROM scoped_files) ct
      JOIN "Customer" cu ON cu.id = ct."customerId"
      GROUP BY ct.type
    )
    SELECT
      fp.*,
      COALESCE(pp.pending, 0) AS "pendingPromiseCount",
      COALESCE(pp.broken, 0) AS "brokenPromiseCount",
      COALESCE(pp.today, 0) AS "todayPromiseCount",
      COALESCE(rp.high, 0) AS "highRiskCustomerCount",
      COALESCE(rp.avg, 0) AS "averageRiskScore"
    FROM file_part fp
    LEFT JOIN promise_part pp ON pp.k = fp.k
    LEFT JOIN risk_part rp ON rp.k = fp.k
  `;

  const parsed = z.array(dashboardKpiRowSchema).parse(rows);
  const toRaw = (row: z.infer<typeof dashboardKpiRowSchema> | undefined): DashboardKpiRaw =>
    row === undefined
      ? ZERO_KPIS
      : {
          totalFileCount: Number(row.totalFileCount),
          activeFileCount: Number(row.activeFileCount),
          overdueFileCount: Number(row.overdueFileCount),
          overdueCustomerCount: Number(row.overdueCustomerCount),
          totalOutstandingBalance: decimalToMinorUnits(row.totalOutstandingBalance),
          notYetDueAmount: decimalToMinorUnits(row.notYetDueAmount),
          totalOverdueAmount: decimalToMinorUnits(row.totalOverdueAmount),
          totalCollectedToday: decimalToMinorUnits(row.totalCollectedToday),
          totalCollectedInPeriod: decimalToMinorUnits(row.totalCollectedInPeriod),
          dueInPeriod: decimalToMinorUnits(row.dueInPeriod),
          paidOfDueInPeriod: decimalToMinorUnits(row.paidOfDueInPeriod),
          openTaskCount: Number(row.openTaskCount),
          pendingPromiseCount: Number(row.pendingPromiseCount),
          brokenPromiseCount: Number(row.brokenPromiseCount),
          todayPromiseCount: Number(row.todayPromiseCount),
          dueTodayAmount: decimalToMinorUnits(row.dueTodayAmount),
          legalFollowUpAmount: decimalToMinorUnits(row.legalFollowUpAmount),
          atRiskAmount: decimalToMinorUnits(row.atRiskAmount),
          highRiskCustomerCount: Number(row.highRiskCustomerCount),
          averageRiskScore: Number(row.averageRiskScore),
        };
  const by = (k: string) => toRaw(parsed.find((r) => r.k === k));
  // Pending/broken promises of the scoped customers that are not tied to a
  // file count in the combined figure only (promise_part's 'NONE' group).
  return { combined: by('ALL'), byType: { TEDAVI: by('TEDAVI'), ORTODONTI: by('ORTODONTI') } };
};

// ══════════════════════════════════════════════════════════════════════
// Executive summary — the owner / general-manager view. Per branch plus an
// all-branches total (GROUPING SETS), in one pass so every figure on the
// page comes from the same snapshot:
//   - portfolio (ACTIVE files): file total, and the open balance of their
//     ACTIVE plans split into not-yet-overdue and overdue (by installment
//     status, as the dashboard does), overdue further aged by days past due
//     and not-yet-overdue by days until due;
//   - the same portfolio by Alacak Türü (TEDAVI / ORTODONTI): active file
//     count, file total and open balance per type, so the dashboard's type
//     split comes from this very snapshot and adds up to the totals (the
//     service checks it: domain splitByReceivableType);
//   - period: cash collected (non-cancelled collections, any file status —
//     a file completed this month was still collected this month) and the
//     installments due in the window with what has been paid on them.
// Per-file pre-aggregation first: joining installments and collections
// straight onto files would multiply one by the other.
// ══════════════════════════════════════════════════════════════════════
const executiveRowSchema = z.object({
  branchId: z.string().uuid().nullable(),
  // Set on the per-type total rows (GROUPING SETS (pf.type)); null on the
  // branch rows and the grand total.
  type: z.enum(['TEDAVI', 'ORTODONTI']).nullable(),
  branchName: z.string().nullable(),
  activeFileCount: countSchema,
  overdueFileCount: countSchema,
  totalDebt: decimalLikeSchema,
  notYetDue: decimalLikeSchema,
  overdue: decimalLikeSchema,
  overdueEarly: decimalLikeSchema,
  overdueFollowUp: decimalLikeSchema,
  overdueSerious: decimalLikeSchema,
  overdueCritical: decimalLikeSchema,
  overdueLegal: decimalLikeSchema,
  upcoming0To30: decimalLikeSchema,
  upcoming31To60: decimalLikeSchema,
  upcoming61To90: decimalLikeSchema,
  upcoming90Plus: decimalLikeSchema,
  collectedInPeriod: decimalLikeSchema,
  dueInPeriod: decimalLikeSchema,
  paidOfDueInPeriod: decimalLikeSchema,
  tedaviActiveFileCount: countSchema,
  tedaviTotalDebt: decimalLikeSchema,
  tedaviOutstanding: decimalLikeSchema,
  ortodontiActiveFileCount: countSchema,
  ortodontiTotalDebt: decimalLikeSchema,
  ortodontiOutstanding: decimalLikeSchema,
});

export type ExecutiveTypeRow = { type: ReceivableType; activeFileCount: number; totalDebt: bigint; outstanding: bigint };

// Money as bigint minor units; the service derives ratios and ranking.
export type ExecutiveRow = {
  branchId: string | null;
  // null: a branch row or the grand total; set: that type's total.
  type: ReceivableType | null;
  branchName: string | null;
  activeFileCount: number;
  overdueFileCount: number;
  totalDebt: bigint;
  notYetDue: bigint;
  overdue: bigint;
  overdueByBucket: { EARLY: bigint; FOLLOW_UP: bigint; SERIOUS: bigint; CRITICAL: bigint; LEGAL_CANDIDATE: bigint };
  upcoming: { due0To30: bigint; due31To60: bigint; due61To90: bigint; due90Plus: bigint };
  collectedInPeriod: bigint;
  dueInPeriod: bigint;
  paidOfDueInPeriod: bigint;
  // Tedavi first, then Ortodonti (ReceivableType order).
  byType: ExecutiveTypeRow[];
};

// The executive queries' branch scope. undefined = every branch (GM /
// ACCOUNTING); a branch manager's own branchId otherwise. The service
// decides it from the caller's role — never from the request. Each query
// applies it at every level that touches branch data (files, branches,
// users), so a missed join cannot widen what a scoped caller sees.
// receivableType (§4 ALACAK TÜRÜ) narrows every executive query to one
// type's files the same way — the request's filter, applied inside the
// role's scope, never widening it.
export type ExecutiveScope = { branchId?: string | undefined; receivableType?: ReceivableType | undefined };

const fileScopeSql = (scope: ExecutiveScope) =>
  Prisma.sql`${scope.branchId ? Prisma.sql`AND f."branchId" = ${scope.branchId}::uuid` : Prisma.empty} ${receivableTypeFilterSql(scope.receivableType)}`;

// Dates are YYYY-MM-DD calendar dates; asOf is "today", injected.
export const getExecutiveFigures = async (dateFrom: string, dateTo: string, asOf: string, scope: ExecutiveScope = {}): Promise<ExecutiveRow[]> => {
  const rows = await prisma.$queryRaw`
    WITH inst AS (
      SELECT
        i."planId",
        i.amount,
        i."paidAmount",
        i."dueDate",
        (i.amount - i."paidAmount") AS remaining,
        i.status IN ('OVERDUE', 'PARTIAL_OVERDUE') AS "isOverdue",
        (${asOf}::date - ${effectiveDueSql}) AS "daysLate"
      FROM "Installment" i
    ),
    per_file_inst AS (
      SELECT
        p."fileId" AS "fileId",
        SUM(remaining) FILTER (WHERE NOT "isOverdue") AS "notYetDue",
        SUM(remaining) FILTER (WHERE "isOverdue") AS overdue,
        SUM(remaining) FILTER (WHERE "isOverdue" AND "daysLate" <= 7) AS "overdueEarly",
        SUM(remaining) FILTER (WHERE "isOverdue" AND "daysLate" BETWEEN 8 AND 30) AS "overdueFollowUp",
        SUM(remaining) FILTER (WHERE "isOverdue" AND "daysLate" BETWEEN 31 AND 60) AS "overdueSerious",
        SUM(remaining) FILTER (WHERE "isOverdue" AND "daysLate" BETWEEN 61 AND 90) AS "overdueCritical",
        SUM(remaining) FILTER (WHERE "isOverdue" AND "daysLate" > 90) AS "overdueLegal",
        SUM(remaining) FILTER (WHERE NOT "isOverdue" AND -"daysLate" <= 30) AS "upcoming0To30",
        SUM(remaining) FILTER (WHERE NOT "isOverdue" AND -"daysLate" BETWEEN 31 AND 60) AS "upcoming31To60",
        SUM(remaining) FILTER (WHERE NOT "isOverdue" AND -"daysLate" BETWEEN 61 AND 90) AS "upcoming61To90",
        SUM(remaining) FILTER (WHERE NOT "isOverdue" AND -"daysLate" > 90) AS "upcoming90Plus",
        BOOL_OR("isOverdue" AND remaining > 0) AS "hasOverdue",
        SUM(amount) FILTER (WHERE "dueDate" BETWEEN ${dateFrom}::date AND ${dateTo}::date) AS "dueInPeriod",
        SUM("paidAmount") FILTER (WHERE "dueDate" BETWEEN ${dateFrom}::date AND ${dateTo}::date) AS "paidOfDueInPeriod"
      FROM inst
      JOIN "InstallmentPlan" p ON p.id = inst."planId" AND p.status = 'ACTIVE'
      GROUP BY p."fileId"
    ),
    per_file_coll AS (
      SELECT c."fileId" AS "fileId", SUM(c.amount) AS collected
      FROM "Collection" c
      WHERE c."cancelledAt" IS NULL AND c."paidAt" BETWEEN ${dateFrom}::date AND ${dateTo}::date
      GROUP BY c."fileId"
    ),
    -- Cohort only (see cohortAmountSql): what was paid on superseded plan
    -- versions, due in the period, counts as both due and paid.
    per_file_superseded AS (
      SELECT p."fileId" AS "fileId", SUM(i."paidAmount") AS paid
      FROM "Installment" i
      JOIN "InstallmentPlan" p ON p.id = i."planId" AND p.status = 'SUPERSEDED'
      WHERE i."dueDate" BETWEEN ${dateFrom}::date AND ${dateTo}::date AND i.status <> 'CANCELLED'
      GROUP BY p."fileId"
    ),
    per_file AS (
      SELECT
        f.id,
        f."branchId",
        f.status = 'ACTIVE' AS "isActive",
        f.status NOT IN ('DRAFT', 'CANCELLED') AS "isLive",
        f.type,
        f."totalAmount",
        pfi.*,
        pfc.collected,
        pfs.paid AS "supersededPaidInPeriod"
      FROM "ReceivableFile" f
      LEFT JOIN per_file_inst pfi ON pfi."fileId" = f.id
      LEFT JOIN per_file_coll pfc ON pfc."fileId" = f.id
      LEFT JOIN per_file_superseded pfs ON pfs."fileId" = f.id
      WHERE TRUE ${fileScopeSql(scope)}
    )
    SELECT
      b.id AS "branchId",
      CASE WHEN GROUPING(pf.type) = 0 THEN pf.type::text END AS type,
      b.name AS "branchName",
      COUNT(pf.id) FILTER (WHERE pf."isActive") AS "activeFileCount",
      COUNT(pf.id) FILTER (WHERE pf."isActive" AND pf."hasOverdue") AS "overdueFileCount",
      COALESCE(SUM(pf."totalAmount") FILTER (WHERE pf."isActive"), 0) AS "totalDebt",
      COALESCE(SUM(pf."notYetDue") FILTER (WHERE pf."isActive"), 0) AS "notYetDue",
      COALESCE(SUM(pf.overdue) FILTER (WHERE pf."isActive"), 0) AS overdue,
      COALESCE(SUM(pf."overdueEarly") FILTER (WHERE pf."isActive"), 0) AS "overdueEarly",
      COALESCE(SUM(pf."overdueFollowUp") FILTER (WHERE pf."isActive"), 0) AS "overdueFollowUp",
      COALESCE(SUM(pf."overdueSerious") FILTER (WHERE pf."isActive"), 0) AS "overdueSerious",
      COALESCE(SUM(pf."overdueCritical") FILTER (WHERE pf."isActive"), 0) AS "overdueCritical",
      COALESCE(SUM(pf."overdueLegal") FILTER (WHERE pf."isActive"), 0) AS "overdueLegal",
      COALESCE(SUM(pf."upcoming0To30") FILTER (WHERE pf."isActive"), 0) AS "upcoming0To30",
      COALESCE(SUM(pf."upcoming31To60") FILTER (WHERE pf."isActive"), 0) AS "upcoming31To60",
      COALESCE(SUM(pf."upcoming61To90") FILTER (WHERE pf."isActive"), 0) AS "upcoming61To90",
      COALESCE(SUM(pf."upcoming90Plus") FILTER (WHERE pf."isActive"), 0) AS "upcoming90Plus",
      COALESCE(SUM(pf.collected), 0) AS "collectedInPeriod",
      COALESCE(SUM(COALESCE(pf."dueInPeriod", 0) + COALESCE(pf."supersededPaidInPeriod", 0)) FILTER (WHERE pf."isLive"), 0) AS "dueInPeriod",
      COALESCE(SUM(COALESCE(pf."paidOfDueInPeriod", 0) + COALESCE(pf."supersededPaidInPeriod", 0)) FILTER (WHERE pf."isLive"), 0) AS "paidOfDueInPeriod",
      -- by Alacak Türü: the same ACTIVE-file sums, split on f.type
      COUNT(pf.id) FILTER (WHERE pf."isActive" AND pf.type = 'TEDAVI') AS "tedaviActiveFileCount",
      COALESCE(SUM(pf."totalAmount") FILTER (WHERE pf."isActive" AND pf.type = 'TEDAVI'), 0) AS "tedaviTotalDebt",
      COALESCE(SUM(COALESCE(pf."notYetDue", 0) + COALESCE(pf.overdue, 0)) FILTER (WHERE pf."isActive" AND pf.type = 'TEDAVI'), 0) AS "tedaviOutstanding",
      COUNT(pf.id) FILTER (WHERE pf."isActive" AND pf.type = 'ORTODONTI') AS "ortodontiActiveFileCount",
      COALESCE(SUM(pf."totalAmount") FILTER (WHERE pf."isActive" AND pf.type = 'ORTODONTI'), 0) AS "ortodontiTotalDebt",
      COALESCE(SUM(COALESCE(pf."notYetDue", 0) + COALESCE(pf.overdue, 0)) FILTER (WHERE pf."isActive" AND pf.type = 'ORTODONTI'), 0) AS "ortodontiOutstanding"
    FROM "Branch" b
    LEFT JOIN per_file pf ON pf."branchId" = b.id
    -- scoped: only that branch's row, and the total row sums only it
    WHERE TRUE ${scope.branchId ? Prisma.sql`AND b.id = ${scope.branchId}::uuid` : Prisma.empty}
    -- per branch, the grand total, and the total per Alacak Türü (the
    -- dashboard's Karşılaştır view) — one snapshot, so the type rows add up
    -- to the grand total
    GROUP BY GROUPING SETS ((b.id, b.name), (), (pf.type))
    -- a branch with no real file (active, completed or written off; drafts and
    -- cancelled files never happened) has nothing to compare, so it gets no
    -- row whether open or closed; the total row always does; a type row only
    -- for a real type (branches without files group under a NULL type)
    HAVING (GROUPING(b.id) = 1 AND GROUPING(pf.type) = 1)
        OR (GROUPING(b.id) = 0 AND COUNT(pf.id) FILTER (WHERE pf."isLive") > 0)
        OR (GROUPING(pf.type) = 0 AND pf.type IS NOT NULL)
    ORDER BY GROUPING(b.id), GROUPING(pf.type), b.name, pf.type
  `;

  const m = (d: Prisma.Decimal): bigint => decimalToMinorUnits(d);
  return z
    .array(executiveRowSchema)
    .parse(rows)
    .map((r) => ({
      branchId: r.branchId,
      type: r.type === null ? null : ReceivableType[r.type],
      branchName: r.branchName,
      activeFileCount: Number(r.activeFileCount),
      overdueFileCount: Number(r.overdueFileCount),
      totalDebt: m(r.totalDebt),
      notYetDue: m(r.notYetDue),
      overdue: m(r.overdue),
      overdueByBucket: {
        EARLY: m(r.overdueEarly),
        FOLLOW_UP: m(r.overdueFollowUp),
        SERIOUS: m(r.overdueSerious),
        CRITICAL: m(r.overdueCritical),
        LEGAL_CANDIDATE: m(r.overdueLegal),
      },
      upcoming: {
        due0To30: m(r.upcoming0To30),
        due31To60: m(r.upcoming31To60),
        due61To90: m(r.upcoming61To90),
        due90Plus: m(r.upcoming90Plus),
      },
      collectedInPeriod: m(r.collectedInPeriod),
      dueInPeriod: m(r.dueInPeriod),
      paidOfDueInPeriod: m(r.paidOfDueInPeriod),
      byType: [
        { type: ReceivableType.TEDAVI, activeFileCount: Number(r.tedaviActiveFileCount), totalDebt: m(r.tedaviTotalDebt), outstanding: m(r.tedaviOutstanding) },
        { type: ReceivableType.ORTODONTI, activeFileCount: Number(r.ortodontiActiveFileCount), totalDebt: m(r.ortodontiTotalDebt), outstanding: m(r.ortodontiOutstanding) },
      ],
    }));
};

const monthlyTrendRowSchema = z.object({
  month: z.string().regex(/^\d{4}-\d{2}$/),
  type: z.enum(['TEDAVI', 'ORTODONTI']).nullable(),
  amount: decimalLikeSchema,
  dueInMonth: decimalLikeSchema,
  paidOfDueInMonth: decimalLikeSchema,
});

// type null: both types; set: that type alone (GROUPING SETS ((m), (m, type))).
export type MonthlyTrendRow = { month: string; type: ReceivableType | null; amount: bigint; dueInMonth: bigint; paidOfDueInMonth: bigint };

// Per calendar month in [fromDate, asOf]: cash collected (non-cancelled, by
// "paidAt") and the installments due that month with what has been paid on
// them — the same rules as getExecutiveFigures' collectedInPeriod /
// dueInPeriod / paidOfDueInPeriod (ACTIVE plans of live files), so a month
// reads exactly like the period figures for that window. Cash and dues are
// separate row sources stacked with UNION ALL before grouping; joining
// collections to installments would multiply one by the other. Months with
// nothing in them are absent (the service zero-fills).
export const getMonthlyTrend = async (fromDate: string, asOf: string, scope: ExecutiveScope = {}): Promise<MonthlyTrendRow[]> => {
  const rows = await prisma.$queryRaw`
    WITH facts AS (
      SELECT date_trunc('month', c."paidAt") AS m, f.type AS type, c.amount AS amount, 0::numeric AS due, 0::numeric AS paid
      FROM "Collection" c
      JOIN "ReceivableFile" f ON f.id = c."fileId"
      WHERE c."cancelledAt" IS NULL AND c."paidAt" BETWEEN ${fromDate}::date AND ${asOf}::date
        ${fileScopeSql(scope)}
      UNION ALL
      SELECT date_trunc('month', i."dueDate"), f.type, 0::numeric, ${cohortAmountSql}, i."paidAmount"
      FROM "Installment" i
      ${cohortPlanJoinSql}
      JOIN "ReceivableFile" f ON f.id = p."fileId" AND f.status NOT IN ('DRAFT', 'CANCELLED')
      WHERE i."dueDate" BETWEEN ${fromDate}::date AND ${asOf}::date
        ${fileScopeSql(scope)}
    )
    SELECT
      to_char(m, 'YYYY-MM') AS month,
      CASE WHEN GROUPING(type) = 0 THEN type::text END AS type,
      SUM(amount) AS amount, SUM(due) AS "dueInMonth", SUM(paid) AS "paidOfDueInMonth"
    FROM facts
    GROUP BY GROUPING SETS ((m), (m, type))
    ORDER BY m, GROUPING(type) DESC, type
  `;
  return z
    .array(monthlyTrendRowSchema)
    .parse(rows)
    .map((r) => ({
      month: r.month,
      type: r.type === null ? null : ReceivableType[r.type],
      amount: decimalToMinorUnits(r.amount),
      dueInMonth: decimalToMinorUnits(r.dueInMonth),
      paidOfDueInMonth: decimalToMinorUnits(r.paidOfDueInMonth),
    }));
};

const monthOutlookRowSchema = z.object({
  type: z.enum(['TEDAVI', 'ORTODONTI']).nullable(),
  collectedThisMonth: decimalLikeSchema,
  missedThisMonth: decimalLikeSchema,
  expectedNextMonth: decimalLikeSchema,
});

export type MonthOutlookFigures = { collectedThisMonth: bigint; missedThisMonth: bigint; expectedNextMonth: bigint };
// Both types, and each type alone (same statement).
export type MonthOutlookRow = MonthOutlookFigures & { byType: Record<ReceivableType, MonthOutlookFigures> };

// The dashboard's month outlook bars (all dates YYYY-MM-DD, İstanbul):
//  · collectedThisMonth — cash in from the 1st to today: non-cancelled
//    collections by "paidAt", the same rule as collectedInPeriod.
//  · missedThisMonth — still unpaid on open installments whose effective
//    due date (§8.1: COALESCE(carriedDueDate, dueDate)) fell this month
//    before today. A carried remainder is owed on the date it moved to, so
//    it is not "missed" until then — and if it moved into next month it is
//    next month's expectation instead. Today's dues are not missed yet.
//  · expectedNextMonth — still unpaid on open installments whose effective
//    due date falls in next month, carried remainders included.
// Both installment figures read the plan in force of ACTIVE files only (a
// completed or written-off file has nothing left to collect) and the
// remaining amount (amount - paidAmount) per installment, so an early or
// partial payment is not counted twice and the carry never double-counts.
export const getMonthOutlook = async (
  monthStart: string,
  today: string,
  nextMonthStart: string,
  nextMonthEnd: string,
  scope: ExecutiveScope = {},
): Promise<MonthOutlookRow> => {
  const rows = await prisma.$queryRaw`
    WITH open_inst AS (
      SELECT f.type, (i.amount - i."paidAmount") AS remaining, ${effectiveDueSql} AS "effectiveDue"
      FROM "Installment" i
      JOIN "InstallmentPlan" p ON p.id = i."planId" AND p.status = 'ACTIVE'
      JOIN "ReceivableFile" f ON f.id = p."fileId" AND f.status = 'ACTIVE'
      WHERE i.status <> 'CANCELLED'
        AND i.amount > i."paidAmount"
        AND ${effectiveDueSql} BETWEEN ${monthStart}::date AND ${nextMonthEnd}::date
        ${fileScopeSql(scope)}
    ),
    facts AS (
      SELECT f.type, c.amount AS collected, 0::numeric AS missed, 0::numeric AS expected
      FROM "Collection" c
      JOIN "ReceivableFile" f ON f.id = c."fileId"
      WHERE c."cancelledAt" IS NULL AND c."paidAt" BETWEEN ${monthStart}::date AND ${today}::date
        ${fileScopeSql(scope)}
      UNION ALL
      SELECT type, 0, remaining, 0 FROM open_inst
      WHERE "effectiveDue" >= ${monthStart}::date AND "effectiveDue" < ${today}::date
      UNION ALL
      SELECT type, 0, 0, remaining FROM open_inst
      WHERE "effectiveDue" BETWEEN ${nextMonthStart}::date AND ${nextMonthEnd}::date
    )
    SELECT
      CASE WHEN GROUPING(type) = 0 THEN type::text END AS type,
      COALESCE(SUM(collected), 0) AS "collectedThisMonth",
      COALESCE(SUM(missed), 0) AS "missedThisMonth",
      COALESCE(SUM(expected), 0) AS "expectedNextMonth"
    FROM facts
    GROUP BY GROUPING SETS ((), (type))
  `;
  const parsed = z.array(monthOutlookRowSchema).parse(rows);
  const figures = (r: z.infer<typeof monthOutlookRowSchema> | undefined): MonthOutlookFigures => ({
    collectedThisMonth: r ? decimalToMinorUnits(r.collectedThisMonth) : 0n,
    missedThisMonth: r ? decimalToMinorUnits(r.missedThisMonth) : 0n,
    expectedNextMonth: r ? decimalToMinorUnits(r.expectedNextMonth) : 0n,
  });
  return {
    ...figures(parsed.find((r) => r.type === null)),
    byType: { TEDAVI: figures(parsed.find((r) => r.type === 'TEDAVI')), ORTODONTI: figures(parsed.find((r) => r.type === 'ORTODONTI')) },
  };
};

const personnelRowSchema = z.object({
  staffId: z.string().uuid(),
  name: z.string(),
  collectedInPeriod: decimalLikeSchema,
  activeFiles: countSchema,
  overdueFiles: countSchema,
});

export type PersonnelRow = { staffId: string; name: string; collectedInPeriod: bigint; activeFiles: number; overdueFiles: number };

// Per person, in scope, for the dashboard's Personel Performansı. Each
// figure uses the definition of the list it links to, so a number and the
// list behind it always agree:
//   - collectedInPeriod: non-cancelled cash posted by them ("createdById",
//     as /collections?staffId) in [dateFrom, dateTo];
//   - activeFiles / overdueFiles: ACTIVE files assigned to them
//     ("assignedUserId", as /files?staffId), overdue = an ACTIVE plan with
//     an OVERDUE / PARTIAL_OVERDUE installment (file.service's
//     hasOverdueInstallment, /files?health=OVERDUE).
// Who is listed: every active agent and branch manager of the scope (so an
// idle agent shows up as zero rather than disappearing), plus anyone else
// with cash or files in it — e.g. accounting posting a payment. Cash and
// files are aggregated per person in separate CTEs before the join.
export const getPersonnelPerformance = async (dateFrom: string, dateTo: string, scope: ExecutiveScope = {}): Promise<PersonnelRow[]> => {
  const rows = await prisma.$queryRaw`
    WITH cash AS (
      SELECT c."createdById" AS "staffId", SUM(c.amount) AS collected
      FROM "Collection" c
      JOIN "ReceivableFile" f ON f.id = c."fileId"
      WHERE c."cancelledAt" IS NULL AND c."paidAt" BETWEEN ${dateFrom}::date AND ${dateTo}::date
        ${fileScopeSql(scope)}
      GROUP BY c."createdById"
    ),
    files AS (
      SELECT
        f."assignedUserId" AS "staffId",
        COUNT(*) AS "activeFiles",
        COUNT(*) FILTER (WHERE EXISTS (
          SELECT 1
          FROM "InstallmentPlan" p
          JOIN "Installment" i ON i."planId" = p.id
          WHERE p."fileId" = f.id AND p.status = 'ACTIVE' AND i.status IN ('OVERDUE', 'PARTIAL_OVERDUE')
        )) AS "overdueFiles"
      FROM "ReceivableFile" f
      WHERE f.status = 'ACTIVE' AND f."assignedUserId" IS NOT NULL
        ${fileScopeSql(scope)}
      GROUP BY f."assignedUserId"
    )
    SELECT
      u.id AS "staffId",
      u."fullName" AS name,
      COALESCE(cash.collected, 0) AS "collectedInPeriod",
      COALESCE(files."activeFiles", 0) AS "activeFiles",
      COALESCE(files."overdueFiles", 0) AS "overdueFiles"
    FROM "User" u
    LEFT JOIN cash ON cash."staffId" = u.id
    LEFT JOIN files ON files."staffId" = u.id
    WHERE cash."staffId" IS NOT NULL
       OR files."staffId" IS NOT NULL
       OR (
         u."isActive" AND u.role IN ('COLLECTION_AGENT', 'BRANCH_MANAGER')
         ${scope.branchId ? Prisma.sql`AND u."branchId" = ${scope.branchId}::uuid` : Prisma.empty}
       )
  `;
  return z
    .array(personnelRowSchema)
    .parse(rows)
    .map((r) => ({
      staffId: r.staffId,
      name: r.name,
      collectedInPeriod: decimalToMinorUnits(r.collectedInPeriod),
      activeFiles: Number(r.activeFiles),
      overdueFiles: Number(r.overdueFiles),
    }));
};

// ══════════════════════════════════════════════════════════════════════
// Vadeye Göre Aylık Özet — the client's five-column layout (their sketch,
// 2026-10). One row per calendar month in [start, end] (whole months,
// widened by the caller with the domain's wholeMonthRange), every month
// present with zeros, plus a total row (month NULL).
//
//   newDebtAmount     Toplam Borçlandırma — Σ totalAmount of the files
//                     activated (sold) that month: the month of the file's
//                     first plan activation, on the İstanbul calendar;
//                     openedAt for a file without an activation time.
//                     DRAFT files (never sold) and CANCELLED files (the sale
//                     reversed) are left out.
//   expectedAmount    Alınması Gereken — Σ amount of installments due that
//                     month.
//   collectedAmount   Alınan — Σ paidAmount of those same installments,
//                     whenever it was paid.
//   uncollectedAmount Alınamayan — expected − collected, exactly.
//   activeFileCount   Aktif Dosya — distinct files with an installment due
//                     that month (the files behind "Alınması Gereken"). On
//                     the total row each file counts once, not once per
//                     month.
//
// Installments: the plans in force (status ACTIVE — plans stay ACTIVE
// after their file is paid off; a cancelled file's plan and installments
// are CANCELLED), cancelled installments excluded. paidAmount is kept in
// the posting transaction and checked nightly by reconciliation; an
// overpayment goes to an advance, so paidAmount never exceeds amount.
//
// The two cohorts (files sold, installments due) are aggregated on their
// own — each with GROUPING SETS, so the total row's distinct count is a
// real distinct count — and joined to the month list afterwards.
// Timezones: due dates are @db.Date (to_char on ::timestamp, never a bare
// date that Postgres would route through timestamptz and the session
// TimeZone); activation times are UTC timestamps, converted explicitly
// with AT TIME ZONE 'UTC' then 'Europe/Istanbul'.
// ══════════════════════════════════════════════════════════════════════
const monthlySummaryRowSchema = z.object({
  month: z.string().regex(/^\d{4}-\d{2}$/).nullable(),
  newDebtAmount: decimalLikeSchema,
  expectedAmount: decimalLikeSchema,
  collectedAmount: decimalLikeSchema,
  uncollectedAmount: decimalLikeSchema,
  activeFileCount: countSchema,
});

export type MonthlySummaryRow = {
  month: string | null; // "2026-10"; null on the total row
  newDebtAmount: string;
  expectedAmount: string;
  collectedAmount: string;
  uncollectedAmount: string;
  activeFileCount: number;
};

export const getMonthlySummary = async (
  start: Date,
  end: Date,
  filters: { branchId?: string; staffId?: string; receivableType?: ReceivableType } = {},
): Promise<MonthlySummaryRow[]> => {
  // A staff filter is a portfolio: the files assigned to that person.
  const staffFilterSql = filters.staffId ? Prisma.sql`AND f."assignedUserId" = ${filters.staffId}::uuid` : Prisma.empty;

  const rows = await prisma.$queryRaw`
    WITH months AS (
      SELECT to_char(m, 'YYYY-MM') AS month
      FROM generate_series(${sqlDay(start)}::timestamp, ${sqlDay(end)}::timestamp, interval '1 month') AS m
    ),
    sold AS (
      SELECT f.id, f."totalAmount", to_char(
        (COALESCE(
          (SELECT MIN(p."activatedAt") FROM "InstallmentPlan" p WHERE p."fileId" = f.id),
          f."openedAt"
        ) AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Istanbul',
        'YYYY-MM'
      ) AS month
      FROM "ReceivableFile" f
      WHERE f.status NOT IN ('DRAFT', 'CANCELLED')
        ${branchFilterSql(filters.branchId)} ${receivableTypeFilterSql(filters.receivableType)}
        ${staffFilterSql}
    ),
    sold_agg AS (
      SELECT month, SUM("totalAmount") AS new_debt
      FROM sold
      WHERE month >= ${sqlDay(start).slice(0, 7)} AND month <= ${sqlDay(end).slice(0, 7)}
      GROUP BY GROUPING SETS ((month), ())
    ),
    due_agg AS (
      SELECT
        to_char(i."dueDate"::timestamp, 'YYYY-MM') AS month,
        SUM(${cohortAmountSql}) AS expected,
        SUM(i."paidAmount") AS collected,
        COUNT(DISTINCT f.id) AS files
      FROM "Installment" i
      ${cohortPlanJoinSql}
      JOIN "ReceivableFile" f ON f.id = p."fileId"
      WHERE i."dueDate" >= ${sqlDay(start)}::date AND i."dueDate" <= ${sqlDay(end)}::date
        AND i.status <> 'CANCELLED'
        ${branchFilterSql(filters.branchId)} ${receivableTypeFilterSql(filters.receivableType)}
        ${staffFilterSql}
      GROUP BY GROUPING SETS ((to_char(i."dueDate"::timestamp, 'YYYY-MM')), ())
    ),
    report_rows AS (
      SELECT month FROM months
      UNION ALL
      SELECT NULL
    )
    SELECT
      r.month,
      COALESCE(s.new_debt, 0) AS "newDebtAmount",
      COALESCE(d.expected, 0) AS "expectedAmount",
      COALESCE(d.collected, 0) AS "collectedAmount",
      COALESCE(d.expected, 0) - COALESCE(d.collected, 0) AS "uncollectedAmount",
      COALESCE(d.files, 0) AS "activeFileCount"
    FROM report_rows r
    LEFT JOIN sold_agg s ON s.month IS NOT DISTINCT FROM r.month
    LEFT JOIN due_agg d ON d.month IS NOT DISTINCT FROM r.month
    ORDER BY r.month ASC NULLS LAST
  `;

  return z
    .array(monthlySummaryRowSchema)
    .parse(rows)
    .map((r) => ({
      month: r.month,
      newDebtAmount: minorUnits(r.newDebtAmount),
      expectedAmount: minorUnits(r.expectedAmount),
      collectedAmount: minorUnits(r.collectedAmount),
      uncollectedAmount: minorUnits(r.uncollectedAmount),
      activeFileCount: Number(r.activeFileCount),
    }));
};

// ══════════════════════════════════════════════════════════════════════
// Borç Azaltma / Silme Raporu (client, 2026-11-01). Every approved debt
// reduction and write-off decided in [dateFrom, dateTo] (İstanbul calendar
// days of the approval), from DebtAdjustment joined to its change request:
// who asked, who approved, how much, why. Rows from before change requests
// existed (no changeRequestId) still appear, with the adjustment's own
// creator as the approver. A total row (kind null) closes the list.
// Scope: branchId (and, for an agent, their own files — staffId).
// ══════════════════════════════════════════════════════════════════════
const debtAdjustmentRowSchema = z.object({
  adjustmentId: z.string().uuid(),
  decidedAt: z.coerce.date(),
  fileId: z.string().uuid(),
  fileNo: z.string(),
  branchId: z.string().uuid(),
  kind: z.enum(['REDUCTION', 'WRITE_OFF']),
  amount: decimalLikeSchema,
  currency: z.string(),
  reason: z.string(),
  requestId: z.string().uuid().nullable(),
  requestedByName: z.string().nullable(),
  approvedByName: z.string().nullable(),
  requestedAt: z.coerce.date().nullable(),
});

export type DebtAdjustmentReportRow = {
  adjustmentId: string | null;
  decidedAt: Date | null;
  fileId: string | null;
  fileNo: string | null;
  branchId: string | null;
  kind: 'REDUCTION' | 'WRITE_OFF' | null;
  amount: string;
  currency: string | null;
  reason: string | null;
  requestId: string | null;
  requestedByName: string | null;
  approvedByName: string | null;
  requestedAt: Date | null;
};

export const getDebtAdjustmentReport = async (
  dateFrom: Date,
  dateTo: Date,
  scope: { branchId?: string | undefined; staffId?: string | undefined; receivableType?: ReceivableType | undefined } = {},
): Promise<DebtAdjustmentReportRow[]> => {
  // Whole İstanbul days: [dateFrom 00:00, dateTo + 1 00:00) at UTC+3.
  const from = new Date(Date.UTC(dateFrom.getUTCFullYear(), dateFrom.getUTCMonth(), dateFrom.getUTCDate()) - 3 * 3_600_000);
  const to = new Date(Date.UTC(dateTo.getUTCFullYear(), dateTo.getUTCMonth(), dateTo.getUTCDate() + 1) - 3 * 3_600_000);
  const rows = z.array(debtAdjustmentRowSchema).parse(await prisma.$queryRaw`
    SELECT
      da.id AS "adjustmentId",
      COALESCE(cr."decidedAt", da."createdAt") AS "decidedAt",
      f.id AS "fileId",
      f."fileNo",
      f."branchId",
      da.kind::text AS kind,
      da.amount,
      da.currency,
      da.reason,
      cr.id AS "requestId",
      ru."fullName" AS "requestedByName",
      COALESCE(au."fullName", cu."fullName") AS "approvedByName",
      cr."requestedAt"
    FROM "DebtAdjustment" da
    JOIN "ReceivableFile" f ON f.id = da."fileId"
    LEFT JOIN "ChangeRequest" cr ON cr.id = da."changeRequestId"
    LEFT JOIN "User" ru ON ru.id = cr."requestedById"
    LEFT JOIN "User" au ON au.id = cr."decidedById"
    LEFT JOIN "User" cu ON cu.id = da."createdById"
    WHERE COALESCE(cr."decidedAt", da."createdAt") >= ${from}
      AND COALESCE(cr."decidedAt", da."createdAt") < ${to}
      ${branchFilterSql(scope.branchId)} ${receivableTypeFilterSql(scope.receivableType)}
      ${scope.staffId ? Prisma.sql`AND f."assignedUserId" = ${scope.staffId}::uuid` : Prisma.empty}
    ORDER BY COALESCE(cr."decidedAt", da."createdAt") ASC, da.id ASC
  `);

  const lines: DebtAdjustmentReportRow[] = rows.map((r) => ({
    adjustmentId: r.adjustmentId,
    decidedAt: r.decidedAt,
    fileId: r.fileId,
    fileNo: r.fileNo,
    branchId: r.branchId,
    kind: r.kind,
    amount: minorUnits(r.amount),
    currency: r.currency,
    reason: r.reason,
    requestId: r.requestId,
    requestedByName: r.requestedByName,
    approvedByName: r.approvedByName,
    requestedAt: r.requestedAt,
  }));
  const total = lines.reduce((sum, l) => sum + BigInt(l.amount), 0n);
  return [
    ...lines,
    {
      adjustmentId: null,
      decidedAt: null,
      fileId: null,
      fileNo: null,
      branchId: null,
      kind: null,
      amount: total.toString(),
      currency: null,
      reason: null,
      requestId: null,
      requestedByName: null,
      approvedByName: null,
      requestedAt: null,
    },
  ];
};
