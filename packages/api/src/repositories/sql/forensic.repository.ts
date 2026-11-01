import { FINANCIAL_AUDIT_ACTIONS, financialAuditActionSchema } from '@alacak-takip/shared';
import { Prisma } from '@prisma/client';
import { z } from 'zod';

import { prisma } from '../../db.js';
import { decimalToMinorUnits } from '../../services/money.util.js';

// ══════════ Adli Muhasebe — reads (§12.4) ══════════
// Read-only. Every query names its columns, and only allowlisted ones: no
// description, cancellationNote, note, receiptNo, ip, userAgent, and nothing
// from Customer or User beyond ids. This is the first of the two allowlist
// layers; services/forensicCase.ts parses everything through the shared
// .strict() schemas before a tool may return it.

const UUID_RE = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';

export const findFindingById = (findingId: string) =>
  prisma.reconciliationFinding.findUnique({
    where: { id: findingId },
    select: { id: true, checkName: true, entityType: true, entityId: true, expected: true, actual: true, detectedAt: true, resolvedAt: true },
  });
export type FindingRow = NonNullable<Awaited<ReturnType<typeof findFindingById>>>;

// The customer a finding's record belongs to (§12.4 investigation scope).
// null when the record is gone or the entity type is not one §12.3 writes.
export const findFindingCustomerId = async (entityType: string, entityId: string): Promise<string | null> => {
  switch (entityType) {
    case 'Installment': {
      const row = await prisma.installment.findUnique({ where: { id: entityId }, select: { plan: { select: { file: { select: { customerId: true } } } } } });
      return row?.plan.file.customerId ?? null;
    }
    case 'Collection':
      return (await prisma.collection.findUnique({ where: { id: entityId }, select: { customerId: true } }))?.customerId ?? null;
    case 'ReceivableFile':
      return (await prisma.receivableFile.findUnique({ where: { id: entityId }, select: { customerId: true } }))?.customerId ?? null;
    case 'InstallmentPlan': {
      const row = await prisma.installmentPlan.findUnique({ where: { id: entityId }, select: { file: { select: { customerId: true } } } });
      return row?.file.customerId ?? null;
    }
    case 'CustomerAdvance':
      return (await prisma.customerAdvance.findUnique({ where: { id: entityId }, select: { customerId: true } }))?.customerId ?? null;
    case 'ChangeRequest': {
      const row = await prisma.changeRequest.findUnique({ where: { id: entityId }, select: { file: { select: { customerId: true } } } });
      return row?.file.customerId ?? null;
    }
    default:
      return null;
  }
};

export const findScopeFiles = (customerId: string) =>
  prisma.receivableFile.findMany({ where: { customerId }, select: { id: true, currency: true }, orderBy: { id: 'asc' } });

export const findScopeCollections = (fileIds: string[]) =>
  prisma.collection.findMany({
    where: { fileId: { in: fileIds } },
    select: {
      id: true,
      fileId: true,
      amount: true,
      currency: true,
      paidAt: true,
      method: true,
      isDownPayment: true,
      createdAt: true,
      createdById: true,
      cancelledAt: true,
      cancelledById: true,
      replacesId: true,
      fundedByAdvanceId: true,
      allocations: { select: { installmentId: true, amount: true, isReversal: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
export type ScopeCollectionRow = Awaited<ReturnType<typeof findScopeCollections>>[number];

export const findScopeInstallments = (fileIds: string[]) =>
  prisma.installment.findMany({
    where: { plan: { fileId: { in: fileIds } } },
    select: { id: true, planId: true, seq: true, dueDate: true, amount: true, paidAmount: true, status: true, plan: { select: { fileId: true } } },
    orderBy: [{ planId: 'asc' }, { seq: 'asc' }],
  });
export type ScopeInstallmentRow = Awaited<ReturnType<typeof findScopeInstallments>>[number];

export const findScopePlanIds = async (fileIds: string[]): Promise<string[]> =>
  (await prisma.installmentPlan.findMany({ where: { fileId: { in: fileIds } }, select: { id: true } })).map((p) => p.id);

export const findScopeAdvances = (customerId: string) =>
  prisma.customerAdvance.findMany({
    where: { customerId },
    select: { id: true, amount: true, usedAmount: true, currency: true, sourceCollectionId: true, voidedAt: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
export type ScopeAdvanceRow = Awaited<ReturnType<typeof findScopeAdvances>>[number];

export const findScopeRefundIds = async (customerId: string): Promise<string[]> =>
  (await prisma.refund.findMany({ where: { customerId }, select: { id: true } })).map((r) => r.id);

// The customer's whole ledger: a collection's ADVANCE_IN and ADVANCE_APPLIED
// legs can sit on another of the customer's files, or on none.
export const findScopeLedger = (customerId: string) =>
  prisma.ledgerEntry.findMany({
    where: { customerId },
    select: {
      id: true,
      fileId: true,
      entryDate: true,
      entryType: true,
      debit: true,
      credit: true,
      currency: true,
      sourceType: true,
      sourceId: true,
      reversesId: true,
      createdAt: true,
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
export type ScopeLedgerRow = Awaited<ReturnType<typeof findScopeLedger>>[number];

const decimalOrNull = z
  .custom<Prisma.Decimal | string | number | null>((v) => v === null || v instanceof Prisma.Decimal || typeof v === 'string' || typeof v === 'number')
  .transform((v) => (v === null ? null : decimalToMinorUnits(new Prisma.Decimal(String(v)))));

const auditRowSchema = z.object({
  id: z.coerce.bigint(),
  occurredAt: z.date(),
  action: financialAuditActionSchema,
  entityType: z.string(),
  entityId: z.string(),
  userId: z.string().nullable(),
  requestId: z.string().nullable(),
  // Read only so presentFinancialAuditRow can find the amount; its free-text
  // fields (reason) never leave the service.
  newValue: z.unknown(),
  entityAmount: decimalOrNull,
});
export type ScopeAuditRow = z.infer<typeof auditRowSchema>;

export type AuditTrailFilter = { entityId: string } | { requestId: string };

// Financial audit rows on the scope's own records — never another
// customer's, whatever id is asked for — narrowed to one entity or one
// request. The (entityType, entityId) pairs drive the
// audit_logs(entityType, entityId, occurredAt) index. limit + 1 rows are
// read so the caller can say whether the answer was cut short.
export const findScopeAuditRows = async (
  scopeEntities: ReadonlyArray<{ entityType: string; entityId: string }>,
  filter: AuditTrailFilter,
  limit: number,
): Promise<ScopeAuditRow[]> => {
  if (scopeEntities.length === 0) return [];
  const types = scopeEntities.map((e) => e.entityType);
  const ids = scopeEntities.map((e) => e.entityId);
  const narrow =
    'entityId' in filter ? Prisma.sql`AND a."entityId" = ${filter.entityId}` : Prisma.sql`AND a."requestId" = ${filter.requestId}`;
  const rows = await prisma.$queryRaw<unknown[]>`
    WITH scoped AS (
      SELECT a.id, a."occurredAt", a.action, a."entityType", a."entityId", a."userId", a."requestId", a."newValue",
             CASE WHEN a."entityId" ~ ${UUID_RE} THEN a."entityId"::uuid END AS eid
      FROM audit_logs a
      JOIN unnest(${types}::text[], ${ids}::text[]) AS s("entityType", "entityId")
        ON a."entityType" = s."entityType" AND a."entityId" = s."entityId"
      WHERE a.action = ANY(${[...FINANCIAL_AUDIT_ACTIONS]}::text[])
        ${narrow}
    )
    SELECT sc.id, sc."occurredAt", sc.action, sc."entityType", sc."entityId",
           sc."userId"::text AS "userId", sc."requestId", sc."newValue",
           CASE sc.action
             WHEN 'collection.cancel' THEN c.amount
             WHEN 'collection.correct' THEN c.amount
             WHEN 'plan.activate' THEN f."totalAmount"
           END AS "entityAmount"
    FROM scoped sc
    LEFT JOIN "Collection" c ON sc."entityType" = 'Collection' AND c.id = sc.eid
    LEFT JOIN "InstallmentPlan" ip ON sc."entityType" = 'InstallmentPlan' AND ip.id = sc.eid
    LEFT JOIN "ReceivableFile" f ON f.id = ip."fileId"
    ORDER BY sc."occurredAt", sc.id
    LIMIT ${limit + 1}
  `;
  return z.array(auditRowSchema).parse(rows);
};

// ══════════ ForensicReport — insert-only ══════════

export type ForensicReportInsert = Omit<Prisma.ForensicReportUncheckedCreateInput, 'id' | 'createdAt'>;

// One report per finding. A concurrent duplicate loses on the unique key
// and gets the row that won (created: false); nothing is ever updated.
export const insertForensicReport = async (data: ForensicReportInsert): Promise<{ id: string; aiStatus: string; created: boolean }> => {
  try {
    const row = await prisma.forensicReport.create({ data, select: { id: true, aiStatus: true } });
    return { ...row, created: true };
  } catch (error: unknown) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      const existing = await prisma.forensicReport.findUniqueOrThrow({ where: { findingId: data.findingId }, select: { id: true, aiStatus: true } });
      return { ...existing, created: false };
    }
    throw error;
  }
};

export const findForensicReportByFinding = (findingId: string) => prisma.forensicReport.findUnique({ where: { findingId } });

// Findings still waiting for a report, oldest first. Resolved ones are
// left alone: a person has already closed them.
export const findFindingsWithoutReport = async (limit: number): Promise<string[]> =>
  (
    await prisma.reconciliationFinding.findMany({
      where: { forensicReport: null, resolvedAt: null },
      select: { id: true },
      orderBy: [{ detectedAt: 'asc' }, { id: 'asc' }],
      take: limit,
    })
  ).map((f) => f.id);
