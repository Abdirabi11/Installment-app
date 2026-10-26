import type { ForensicCollectionInput, ForensicLedgerInput, ForensicRuleInput } from '@alacak-takip/domain';
import {
  forensicCollectionNodeSchema,
  forensicFindingViewSchema,
  forensicInstallmentNodeSchema,
  forensicLedgerNodeSchema,
  type ForensicCollectionNode,
  type ForensicFindingView,
  type ForensicInstallmentNode,
  type ForensicLedgerNode,
  type ReconciliationCheckName,
} from '@alacak-takip/shared';
import type { Prisma } from '@prisma/client';

import {
  findFindingById,
  findFindingCustomerId,
  findScopeAdvances,
  findScopeCollections,
  findScopeFiles,
  findScopeInstallments,
  findScopeLedger,
  findScopePlanIds,
  findScopeRefundIds,
  type FindingRow,
  type ScopeAdvanceRow,
  type ScopeCollectionRow,
  type ScopeLedgerRow,
} from '../repositories/sql/forensic.repository.js';
import { NotFoundError } from '../security/errors.js';
import { toLocalDate } from './localDate.util.js';
import { decimalToMinorUnits } from './money.util.js';

// ══════════ Adli Muhasebe — the case file of one finding (§12.4) ══════════
// Everything the rules and the tools may look at, loaded once per finding
// and confined to the finding's customer (the investigation scope). Each
// row exists twice: as the domain's bigint input to the rules, and as an
// allowlisted view parsed through the shared .strict() schemas — the only
// form a tool ever returns.

export type ForensicScopeEntity = { entityType: string; entityId: string };

export type ForensicCase = {
  finding: ForensicFindingView;
  checkName: ReconciliationCheckName;
  // null when the finding's record no longer resolves to a customer.
  scope: {
    customerId: string;
    fileIds: ReadonlySet<string>;
    // The audit_logs (entityType, entityId) pairs that belong to the scope.
    entities: readonly ForensicScopeEntity[];
    entityIds: ReadonlySet<string>;
  } | null;
  collections: readonly ForensicCollectionNode[];
  installments: ReadonlyArray<ForensicInstallmentNode & { fileId: string }>;
  ledger: readonly ForensicLedgerNode[];
  ruleInput: ForensicRuleInput;
};

const minor = (d: Prisma.Decimal): bigint => decimalToMinorUnits(d);
// @db.Date columns arrive as UTC midnight; the calendar day is the UTC one.
const isoDay = (d: Date): string => d.toISOString().slice(0, 10);

const toFindingView = (f: FindingRow, scope: ForensicCase['scope']): ForensicFindingView =>
  forensicFindingViewSchema.parse({
    findingId: f.id,
    checkName: f.checkName,
    entityType: f.entityType,
    entityId: f.entityId,
    expected: f.expected,
    actual: f.actual,
    detectedAt: f.detectedAt.toISOString(),
    resolved: f.resolvedAt !== null,
    scope: scope === null ? null : { customerId: scope.customerId, fileIds: [...scope.fileIds] },
  });

const toCollectionNode = (c: ScopeCollectionRow, advances: readonly ScopeAdvanceRow[]): ForensicCollectionNode =>
  forensicCollectionNodeSchema.parse({
    collectionId: c.id,
    fileId: c.fileId,
    amount: minor(c.amount).toString(),
    currency: c.currency,
    paidAt: isoDay(c.paidAt),
    method: c.method,
    isDownPayment: c.isDownPayment,
    createdAt: c.createdAt.toISOString(),
    createdById: c.createdById,
    cancelledAt: c.cancelledAt?.toISOString() ?? null,
    cancelledById: c.cancelledById,
    replacesId: c.replacesId,
    fundedByAdvanceId: c.fundedByAdvanceId,
    allocations: c.allocations.map((a) => ({ installmentId: a.installmentId, amount: minor(a.amount).toString(), isReversal: a.isReversal })),
    bankedAdvances: advances
      .filter((a) => a.sourceCollectionId === c.id)
      .map((a) => ({ advanceId: a.id, amount: minor(a.amount).toString(), usedAmount: minor(a.usedAmount).toString(), voidedAt: a.voidedAt?.toISOString() ?? null })),
  });

const toLedgerNode = (e: ScopeLedgerRow): ForensicLedgerNode =>
  forensicLedgerNodeSchema.parse({
    entryId: e.id,
    fileId: e.fileId,
    entryDate: isoDay(e.entryDate),
    entryType: e.entryType,
    debit: minor(e.debit).toString(),
    credit: minor(e.credit).toString(),
    currency: e.currency,
    sourceType: e.sourceType,
    sourceId: e.sourceId,
    reversesId: e.reversesId,
    createdAt: e.createdAt.toISOString(),
  });

const toCollectionInput = (c: ScopeCollectionRow): ForensicCollectionInput => ({
  id: c.id,
  fileId: c.fileId,
  amount: minor(c.amount),
  currency: c.currency,
  paidAt: toLocalDate(c.paidAt),
  isDownPayment: c.isDownPayment,
  createdAtMs: c.createdAt.getTime(),
  createdById: c.createdById,
  cancelledAtMs: c.cancelledAt?.getTime() ?? null,
  cancelledById: c.cancelledById,
  replacesId: c.replacesId,
  fundedByAdvanceId: c.fundedByAdvanceId,
  allocations: c.allocations.map((a) => ({ installmentId: a.installmentId, amount: minor(a.amount), isReversal: a.isReversal })),
});

const toLedgerInput = (e: ScopeLedgerRow): ForensicLedgerInput => ({
  id: e.id,
  entryType: e.entryType,
  debit: minor(e.debit),
  credit: minor(e.credit),
  currency: e.currency,
  sourceType: e.sourceType,
  sourceId: e.sourceId,
  reversesId: e.reversesId,
});

const EMPTY_INPUT: ForensicRuleInput = { collections: [], installments: [], advances: [], ledger: [] };

export const loadForensicCase = async (findingId: string): Promise<ForensicCase> => {
  const finding = await findFindingById(findingId);
  if (!finding) {
    throw new NotFoundError('Reconciliation finding not found');
  }
  const customerId = await findFindingCustomerId(finding.entityType, finding.entityId);
  if (customerId === null) {
    const view = toFindingView(finding, null);
    return { finding: view, checkName: view.checkName, scope: null, collections: [], installments: [], ledger: [], ruleInput: EMPTY_INPUT };
  }

  const files = await findScopeFiles(customerId);
  const fileIds = files.map((f) => f.id);
  const currencyOfFile = new Map(files.map((f) => [f.id, f.currency]));
  // Installments are loaded by these files' ids, so every one has a file here.
  const fileCurrency = (fileId: string): string => {
    const currency = currencyOfFile.get(fileId);
    if (currency === undefined) throw new Error(`forensic case: installment of file ${fileId} outside the loaded scope`);
    return currency;
  };
  const [collections, installments, advances, ledger, planIds, refundIds] = await Promise.all([
    findScopeCollections(fileIds),
    findScopeInstallments(fileIds),
    findScopeAdvances(customerId),
    findScopeLedger(customerId),
    findScopePlanIds(fileIds),
    findScopeRefundIds(customerId),
  ]);

  const entities: ForensicScopeEntity[] = [
    ...fileIds.map((entityId) => ({ entityType: 'ReceivableFile', entityId })),
    ...collections.map((c) => ({ entityType: 'Collection', entityId: c.id })),
    ...planIds.map((entityId) => ({ entityType: 'InstallmentPlan', entityId })),
    ...advances.map((a) => ({ entityType: 'CustomerAdvance', entityId: a.id })),
    ...refundIds.map((entityId) => ({ entityType: 'Refund', entityId })),
  ];
  const scope: NonNullable<ForensicCase['scope']> = {
    customerId,
    fileIds: new Set(fileIds),
    entities,
    entityIds: new Set([...entities.map((e) => e.entityId), ...installments.map((i) => i.id), ...ledger.map((e) => e.id)]),
  };
  const view = toFindingView(finding, scope);

  return {
    finding: view,
    checkName: view.checkName,
    scope,
    collections: collections.map((c) => toCollectionNode(c, advances)),
    installments: installments.map((i) => ({
      ...forensicInstallmentNodeSchema.parse({
        installmentId: i.id,
        planId: i.planId,
        seq: i.seq,
        dueDate: isoDay(i.dueDate),
        amount: minor(i.amount).toString(),
        paidAmount: minor(i.paidAmount).toString(),
        status: i.status,
      }),
      fileId: i.plan.fileId,
    })),
    ledger: ledger.map(toLedgerNode),
    ruleInput: {
      collections: collections.map(toCollectionInput),
      installments: installments.map((i) => ({
        id: i.id,
        amount: minor(i.amount),
        paidAmount: minor(i.paidAmount),
        currency: fileCurrency(i.plan.fileId),
      })),
      advances: advances.map((a) => ({
        id: a.id,
        amount: minor(a.amount),
        usedAmount: minor(a.usedAmount),
        currency: a.currency,
        sourceCollectionId: a.sourceCollectionId,
        voided: a.voidedAt !== null,
      })),
      ledger: ledger.map(toLedgerInput),
    },
  };
};
