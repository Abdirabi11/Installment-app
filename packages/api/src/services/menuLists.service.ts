import {
  AGING_CLASS_LABELS,
  agingClassRangeLabel,
  type AgingClassCode,
  type LegalCandidateListDto,
  type ListLegalCandidatesQuery,
  type ListOverdueQuery,
  type ListPlansQuery,
  type ListRefundsQuery,
  type OverdueListDto,
  type PlanListDto,
  type RefundListDto,
} from '@alacak-takip/shared';
import { Prisma, Role } from '@prisma/client';
import { z } from 'zod';

import { prisma } from '../db.js';
import { agingClassCaseSql, getOverdueClasses, overdueScopeSql, type OverdueScope } from '../repositories/sql/reports.repository.js';
import type { AuthContext } from '../security/authContext.js';
import { ForbiddenError } from '../security/errors.js';
import { resolveBranchStaffScope } from '../security/scope.js';
import { fileScopeFilter } from './file.service.js';
import { calendarDayRange, istanbulDbDate } from './localDate.util.js';
import { decimalToMinorUnits } from './money.util.js';
import { readAgingClasses } from './settings.service.js';

// ══════════ §3 Ana Menü — the list screens it names that had none ══════════
// Taksit Planları, Gecikmiş Alacaklar (§20), Hukuki Takip Adayları (§26,
// read-only: Hukuki Takip is phase 2, §42) and İadeler (§18). Read-only,
// viewing tier, and the caller's §13.1 scope: an agent their own files, a
// branch manager their branch, accounting / GM every branch (a branchId
// filter narrows) — resolveBranchStaffScope, the rule every report uses.

const assertDataAccess = (auth: AuthContext): void => {
  if (auth.role === Role.SYSTEM_ADMIN) throw new ForbiddenError('SYSTEM_ADMIN has no financial/customer data access');
};

const scopeOf = (auth: AuthContext, q: { branchId?: string | undefined; staffId?: string | undefined; type?: 'TEDAVI' | 'ORTODONTI' | undefined }): OverdueScope => ({
  ...resolveBranchStaffScope(auth, { branchId: q.branchId, staffId: q.staffId }),
  receivableType: q.type,
});

const decimal = z.custom<Prisma.Decimal | string | number>((v) => v !== null && v !== undefined).transform((v) => new Prisma.Decimal(String(v)));
const kurus = (d: Prisma.Decimal): string => decimalToMinorUnits(d).toString();
const day = (d: Date | null): string | null => (d ? d.toISOString().slice(0, 10) : null);
const effectiveDueSql = Prisma.sql`COALESCE(i."carriedDueDate", i."dueDate")`;

// ── Taksit Planları ─────────────────────────────────────────────────────────
const planRow = z.object({
  planId: z.string().uuid(),
  fileId: z.string().uuid(),
  fileNo: z.string(),
  customerId: z.string().uuid(),
  customerName: z.string(),
  branchId: z.string().uuid(),
  type: z.enum(['TEDAVI', 'ORTODONTI']),
  version: z.number().int(),
  status: z.string(),
  changeKind: z.string(),
  installmentCount: z.number().int(),
  activatedAt: z.date().nullable(),
  nextDueDate: z.date().nullable(),
  openAmount: decimal,
  overdueAmount: decimal,
  currency: z.string(),
  total: z.coerce.number(),
});

export const listPlans = async (auth: AuthContext, query: ListPlansQuery): Promise<PlanListDto> => {
  assertDataAccess(auth);
  const scope = scopeOf(auth, query);
  const activated = calendarDayRange(query);
  const status = query.status ?? 'ACTIVE';
  const rows = z.array(planRow).parse(
    await prisma.$queryRaw`
      WITH agg AS (
        SELECT i."planId",
          SUM(i.amount - i."paidAmount") FILTER (WHERE i.status <> 'CANCELLED') AS open,
          SUM(i.amount - i."paidAmount") FILTER (WHERE i.status IN ('OVERDUE', 'PARTIAL_OVERDUE')) AS overdue,
          MIN(${effectiveDueSql}) FILTER (WHERE i.status <> 'CANCELLED' AND i.amount > i."paidAmount") AS "nextDue"
        FROM "Installment" i GROUP BY i."planId"
      )
      SELECT p.id AS "planId", f.id AS "fileId", f."fileNo", cu.id AS "customerId", cu."fullName" AS "customerName",
        f."branchId", f.type::text AS type, p.version, p.status::text AS status, p."changeKind"::text AS "changeKind",
        p."installmentCount", p."activatedAt", a."nextDue" AS "nextDueDate",
        COALESCE(a.open, 0) AS "openAmount", COALESCE(a.overdue, 0) AS "overdueAmount", f.currency,
        COUNT(*) OVER () AS total
      FROM "InstallmentPlan" p
      JOIN "ReceivableFile" f ON f.id = p."fileId"
      JOIN "Customer" cu ON cu.id = f."customerId"
      LEFT JOIN agg a ON a."planId" = p.id
      WHERE p.status::text = ${status} ${overdueScopeSql(scope)}
        ${query.q ? Prisma.sql`AND (f."fileNo" ILIKE ${`%${query.q}%`} OR cu."fullName" ILIKE ${`%${query.q}%`})` : Prisma.empty}
        ${query.overdueOnly ? Prisma.sql`AND COALESCE(a.overdue, 0) > 0` : Prisma.empty}
        ${activated?.gte ? Prisma.sql`AND p."activatedAt" >= ${activated.gte}` : Prisma.empty}
        ${activated?.lte ? Prisma.sql`AND p."activatedAt" < ${new Date(activated.lte.getTime() + 86_400_000)}` : Prisma.empty}
      ORDER BY a."nextDue" ASC NULLS LAST, f."fileNo", p.version DESC
      LIMIT ${query.pageSize} OFFSET ${(query.page - 1) * query.pageSize}
    `,
  );
  return {
    items: rows.map((r) => ({
      planId: r.planId,
      fileId: r.fileId,
      fileNo: r.fileNo,
      customerId: r.customerId,
      customerName: r.customerName,
      branchId: r.branchId,
      type: r.type,
      version: r.version,
      status: r.status,
      changeKind: r.changeKind,
      installmentCount: r.installmentCount,
      activatedAt: r.activatedAt?.toISOString() ?? null,
      nextDueDate: day(r.nextDueDate),
      openAmount: kurus(r.openAmount),
      overdueAmount: kurus(r.overdueAmount),
      currency: r.currency,
    })),
    total: rows[0]?.total ?? 0,
    page: query.page,
    pageSize: query.pageSize,
  };
};

// ── Gecikmiş Alacaklar (§20) ────────────────────────────────────────────────
const overdueRow = z.object({
  installmentId: z.string().uuid(),
  fileId: z.string().uuid(),
  fileNo: z.string(),
  customerId: z.string().uuid(),
  customerName: z.string(),
  type: z.enum(['TEDAVI', 'ORTODONTI']),
  seq: z.number().int(),
  effectiveDue: z.date(),
  days: z.number().int(),
  code: z.string(),
  openAmount: decimal,
  currency: z.string(),
  assignedUserId: z.string().uuid().nullable(),
  legalStatus: z.string(),
  total: z.coerce.number(),
});

export const listOverdue = async (auth: AuthContext, query: ListOverdueQuery, now: Date): Promise<OverdueListDto> => {
  assertDataAccess(auth);
  const scope = scopeOf(auth, query);
  const asOf = istanbulDbDate(now);
  const classes = await readAgingClasses();
  const [summary, rows] = await Promise.all([
    getOverdueClasses(asOf, classes, scope),
    prisma.$queryRaw`
      WITH od AS (
        SELECT i.id AS "installmentId", f.id AS "fileId", f."fileNo", cu.id AS "customerId", cu."fullName" AS "customerName",
          f.type::text AS type, i.seq, ${effectiveDueSql} AS "effectiveDue",
          (${asOf.toISOString().slice(0, 10)}::date - ${effectiveDueSql})::int AS days,
          ${agingClassCaseSql(asOf, classes)} AS code,
          (i.amount - i."paidAmount") AS "openAmount", f.currency, f."assignedUserId", f."legalStatus"::text AS "legalStatus"
        FROM "Installment" i
        JOIN "InstallmentPlan" p ON p.id = i."planId" AND p.status = 'ACTIVE'
        JOIN "ReceivableFile" f ON f.id = p."fileId" AND f.status = 'ACTIVE'
        JOIN "Customer" cu ON cu.id = f."customerId"
        WHERE i.status IN ('OVERDUE', 'PARTIAL_OVERDUE') ${overdueScopeSql(scope)}
      )
      SELECT *, COUNT(*) OVER () AS total FROM od
      WHERE code IS NOT NULL ${query.agingClass ? Prisma.sql`AND code = ${query.agingClass}` : Prisma.empty}
      ORDER BY days DESC, "fileNo", seq
      LIMIT ${query.pageSize} OFFSET ${(query.page - 1) * query.pageSize}
    `.then((r) => z.array(overdueRow).parse(r)),
  ]);
  return {
    classes: classes.map((c) => {
      const s = summary.find((x) => x.code === c.code);
      return {
        code: c.code,
        label: AGING_CLASS_LABELS[c.code],
        rangeLabel: agingClassRangeLabel(c),
        minDays: c.minDays,
        maxDays: c.maxDays,
        installmentCount: s?.installmentCount ?? 0,
        fileCount: s?.fileCount ?? 0,
        amount: s?.amount ?? '0',
      };
    }),
    items: rows.map((r) => ({
      installmentId: r.installmentId,
      fileId: r.fileId,
      fileNo: r.fileNo,
      customerId: r.customerId,
      customerName: r.customerName,
      type: r.type,
      seq: r.seq,
      effectiveDueDate: r.effectiveDue.toISOString().slice(0, 10),
      daysOverdue: r.days,
      agingClass: r.code as AgingClassCode,
      openAmount: kurus(r.openAmount),
      currency: r.currency,
      assignedUserId: r.assignedUserId,
      legalStatus: r.legalStatus,
    })),
    total: rows[0]?.total ?? 0,
    page: query.page,
    pageSize: query.pageSize,
  };
};

// ── Hukuki Takip Adayları (§26: "Belirlenen süreyi aşan dosyalar Hukuki
// Takip Adayları listesine düşmelidir") ────────────────────────────────────
const legalRow = z.object({
  fileId: z.string().uuid(),
  fileNo: z.string(),
  customerId: z.string().uuid(),
  customerName: z.string(),
  branchId: z.string().uuid(),
  type: z.enum(['TEDAVI', 'ORTODONTI']),
  legalStatus: z.string(),
  maxDays: z.number().int(),
  openAmount: decimal,
  overdueAmount: decimal,
  lastPaymentAt: z.date().nullable(),
  lastContactAt: z.date().nullable(),
  currency: z.string(),
  total: z.coerce.number(),
});

export const listLegalCandidates = async (auth: AuthContext, query: ListLegalCandidatesQuery, now: Date): Promise<LegalCandidateListDto> => {
  assertDataAccess(auth);
  const scope = scopeOf(auth, query);
  const asOf = istanbulDbDate(now).toISOString().slice(0, 10);
  const classes = await readAgingClasses();
  // The hukuki takip eşiği: where the last §20 class starts (default 91 days).
  const threshold = classes.at(-1)?.minDays ?? 91;
  const rows = z.array(legalRow).parse(
    await prisma.$queryRaw`
      WITH per_file AS (
        SELECT f.id AS "fileId",
          MAX(${asOf}::date - ${effectiveDueSql}) FILTER (WHERE i.status IN ('OVERDUE', 'PARTIAL_OVERDUE'))::int AS "maxDays",
          SUM(i.amount - i."paidAmount") FILTER (WHERE i.status <> 'CANCELLED') AS open,
          SUM(i.amount - i."paidAmount") FILTER (WHERE i.status IN ('OVERDUE', 'PARTIAL_OVERDUE')) AS overdue
        FROM "Installment" i
        JOIN "InstallmentPlan" p ON p.id = i."planId" AND p.status = 'ACTIVE'
        JOIN "ReceivableFile" f ON f.id = p."fileId" AND f.status = 'ACTIVE'
        WHERE TRUE ${overdueScopeSql(scope)}
        GROUP BY f.id
      )
      SELECT f.id AS "fileId", f."fileNo", cu.id AS "customerId", cu."fullName" AS "customerName", f."branchId",
        f.type::text AS type, f."legalStatus"::text AS "legalStatus", pf."maxDays",
        COALESCE(pf.open, 0) AS "openAmount", COALESCE(pf.overdue, 0) AS "overdueAmount",
        (SELECT MAX(c."paidAt") FROM "Collection" c WHERE c."fileId" = f.id AND c."cancelledAt" IS NULL) AS "lastPaymentAt",
        (SELECT MAX(it."occurredAt") FROM "Interaction" it WHERE it."customerId" = f."customerId") AS "lastContactAt",
        f.currency, COUNT(*) OVER () AS total
      FROM per_file pf
      JOIN "ReceivableFile" f ON f.id = pf."fileId"
      JOIN "Customer" cu ON cu.id = f."customerId"
      WHERE pf."maxDays" >= ${threshold}
      ORDER BY pf."maxDays" DESC, f."fileNo"
      LIMIT ${query.pageSize} OFFSET ${(query.page - 1) * query.pageSize}
    `,
  );
  return {
    thresholdDays: threshold,
    items: rows.map((r) => ({
      fileId: r.fileId,
      fileNo: r.fileNo,
      customerId: r.customerId,
      customerName: r.customerName,
      branchId: r.branchId,
      type: r.type,
      legalStatus: r.legalStatus,
      maxDaysOverdue: r.maxDays,
      openAmount: kurus(r.openAmount),
      overdueAmount: kurus(r.overdueAmount),
      lastPaymentAt: day(r.lastPaymentAt),
      lastContactAt: r.lastContactAt?.toISOString() ?? null,
      currency: r.currency,
    })),
    total: rows[0]?.total ?? 0,
    page: query.page,
    pageSize: query.pageSize,
  };
};

// ── İadeler (§18) ──────────────────────────────────────────────────────────
export const listRefunds = async (auth: AuthContext, query: ListRefundsQuery): Promise<RefundListDto> => {
  assertDataAccess(auth);
  const refundedAt = calendarDayRange(query);
  const where: Prisma.RefundWhereInput = {
    file: { AND: [fileScopeFilter(auth), ...(query.branchId ? [{ branchId: query.branchId }] : [])] },
    ...(query.customerId ? { customerId: query.customerId } : {}),
    ...(query.fileId ? { fileId: query.fileId } : {}),
    ...(refundedAt ? { refundedAt } : {}),
  };
  const [rows, total] = await prisma.$transaction([
    prisma.refund.findMany({
      where,
      include: { file: { select: { fileNo: true, customer: { select: { fullName: true } } } } },
      orderBy: [{ refundedAt: 'desc' }, { createdAt: 'desc' }],
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    }),
    prisma.refund.count({ where }),
  ]);
  const userIds = [...new Set(rows.flatMap((r) => [r.approvedById, r.createdById]))];
  const users = await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, fullName: true } });
  const ref = (id: string) => ({ id, fullName: users.find((u) => u.id === id)?.fullName ?? null });
  return {
    items: rows.map((r) => ({
      id: r.id,
      fileId: r.fileId,
      fileNo: r.file.fileNo,
      customerId: r.customerId,
      customerName: r.file.customer.fullName,
      refundedAt: r.refundedAt.toISOString().slice(0, 10),
      amount: decimalToMinorUnits(r.amount).toString(),
      currency: r.currency,
      reason: r.reason,
      method: r.method,
      accountId: r.accountId,
      approvedBy: ref(r.approvedById),
      createdBy: ref(r.createdById),
      documentId: r.documentId,
      createdAt: r.createdAt.toISOString(),
    })),
    total,
    page: query.page,
    pageSize: query.pageSize,
  };
};
