import { z } from 'zod';

import { isoDaySchema } from './common.js';
import { financialAuditActionSchema } from './financial-audit.js';
import { paymentMethodSchema } from './plan.js';

// ══════════ Adli Muhasebe — the KVKK field allowlist (§12.4) ══════════
// Everything the forensic agent's tools hand to the model is parsed through
// these schemas first. They are the allowlist: UUIDs, kuruş amounts as
// minor-unit strings, currency codes, dates, timestamps, enum values,
// financial audit action keys and counts. Every object is .strict(), so a
// key nobody listed here (a note, a description, an ip) fails the parse —
// the tool call fails closed instead of the field reaching the model.
// There is deliberately no free-text field anywhere below except the
// model's own output (forensicReportPayloadSchema.summary).

const uuidSchema = z.string().uuid();
// Allocation and reversal amounts are signed (a reversal row is the negated
// original), so the forensic views accept a sign. At most 18 digits: every
// money column is DECIMAL(18,2).
const signedMinorUnitsSchema = z.string().regex(/^-?\d{1,18}$/, 'Expected signed minor units');
const minorUnitsSchema = z.string().regex(/^\d{1,18}$/, 'Expected minor units');
const currencyCodeSchema = z.string().regex(/^[A-Z]{3}$/);
const isoInstantSchema = z.string().datetime();
const periodSchema = z.string().regex(/^\d{4}-\d{2}$/);
// Identifiers such as entity and ledger source types: letters only, so no
// sentence can travel in one.
const identifierSchema = z.string().regex(/^[A-Za-z]{1,40}$/);

// §12.3's checks, as recordFinding writes them.
export const RECONCILIATION_CHECK_NAMES = [
  'INSTALLMENT_PAID_AMOUNT',
  'COLLECTION_ALLOCATION_SUM',
  'FILE_LEDGER_BALANCE',
  'PLAN_INV1',
  'ADVANCE_USED_AMOUNT',
  'ACTIVE_PLAN_COUNT',
  'INSTALLMENT_STATUS',
  'WRITTEN_OFF_BALANCE',
  // Plan versions and change requests (client, 2026-11-01).
  'SUPERSEDED_PLAN_SUCCESSOR',
  'APPROVED_REQUEST_RESULT',
  'SINGLE_PENDING_REQUEST',
] as const;
export const reconciliationCheckNameSchema = z.enum(RECONCILIATION_CHECK_NAMES);
export type ReconciliationCheckName = z.infer<typeof reconciliationCheckNameSchema>;

export const FORENSIC_FINDING_ENTITY_TYPES = ['Installment', 'Collection', 'ReceivableFile', 'InstallmentPlan', 'CustomerAdvance', 'ChangeRequest'] as const;
export const forensicFindingEntityTypeSchema = z.enum(FORENSIC_FINDING_ENTITY_TYPES);
export type ForensicFindingEntityType = z.infer<typeof forensicFindingEntityTypeSchema>;

export const LEDGER_ENTRY_TYPES = ['DEBT', 'COLLECTION', 'REFUND', 'WRITE_OFF', 'DISCOUNT', 'ADVANCE_IN', 'ADVANCE_APPLIED', 'REVERSAL'] as const;
export const ledgerEntryTypeSchema = z.enum(LEDGER_ENTRY_TYPES);
export type LedgerEntryTypeValue = z.infer<typeof ledgerEntryTypeSchema>;

export const INSTALLMENT_STATUSES = ['PENDING', 'DUE_TODAY', 'PAID', 'PAID_EARLY', 'PARTIAL', 'PARTIAL_OVERDUE', 'OVERDUE', 'CANCELLED'] as const;

// Posting modes as collection.post writes them (allocationModeSchema kinds).
export const FORENSIC_POSTING_MODES = ['AUTO', 'TARGETED', 'MANUAL'] as const;

// ReconciliationFinding.expected / .actual: minor units, a count, or a
// status with its carried due date ("PAID carriedDueDate=2026-10-01") — all
// written by reconciliation.service, never typed by a person. Bounded to
// that alphabet anyway.
const findingValueSchema = z.string().regex(/^[A-Za-z0-9_=.\- ]{1,120}$/);

// ══════════ Tool outputs ══════════

export const forensicScopeSchema = z
  .object({
    customerId: uuidSchema,
    fileIds: z.array(uuidSchema).max(200),
  })
  .strict();
export type ForensicScope = z.infer<typeof forensicScopeSchema>;

export const forensicFindingViewSchema = z
  .object({
    findingId: uuidSchema,
    checkName: reconciliationCheckNameSchema,
    entityType: forensicFindingEntityTypeSchema,
    entityId: uuidSchema,
    expected: findingValueSchema,
    actual: findingValueSchema,
    detectedAt: isoInstantSchema,
    resolved: z.boolean(),
    // null when the finding's record no longer resolves to a customer.
    scope: forensicScopeSchema.nullable(),
  })
  .strict();
export type ForensicFindingView = z.infer<typeof forensicFindingViewSchema>;

export const forensicAllocationSchema = z
  .object({
    installmentId: uuidSchema,
    amount: signedMinorUnitsSchema,
    isReversal: z.boolean(),
  })
  .strict();

export const forensicBankedAdvanceSchema = z
  .object({
    advanceId: uuidSchema,
    amount: minorUnitsSchema,
    usedAmount: minorUnitsSchema,
    voidedAt: isoInstantSchema.nullable(),
  })
  .strict();

export const forensicCollectionNodeSchema = z
  .object({
    collectionId: uuidSchema,
    fileId: uuidSchema,
    amount: minorUnitsSchema,
    currency: currencyCodeSchema,
    paidAt: isoDaySchema,
    method: paymentMethodSchema,
    isDownPayment: z.boolean(),
    createdAt: isoInstantSchema,
    createdById: uuidSchema,
    cancelledAt: isoInstantSchema.nullable(),
    cancelledById: uuidSchema.nullable(),
    replacesId: uuidSchema.nullable(),
    fundedByAdvanceId: uuidSchema.nullable(),
    allocations: z.array(forensicAllocationSchema),
    bankedAdvances: z.array(forensicBankedAdvanceSchema),
  })
  .strict();
export type ForensicCollectionNode = z.infer<typeof forensicCollectionNodeSchema>;

export const forensicInstallmentNodeSchema = z
  .object({
    installmentId: uuidSchema,
    planId: uuidSchema,
    seq: z.number().int().positive(),
    dueDate: isoDaySchema,
    amount: minorUnitsSchema,
    paidAmount: minorUnitsSchema,
    status: z.enum(INSTALLMENT_STATUSES),
  })
  .strict();
export type ForensicInstallmentNode = z.infer<typeof forensicInstallmentNodeSchema>;

export const forensicLedgerNodeSchema = z
  .object({
    entryId: uuidSchema,
    fileId: uuidSchema.nullable(),
    entryDate: isoDaySchema,
    entryType: ledgerEntryTypeSchema,
    debit: minorUnitsSchema,
    credit: minorUnitsSchema,
    currency: currencyCodeSchema,
    sourceType: identifierSchema,
    sourceId: uuidSchema,
    reversesId: uuidSchema.nullable(),
    createdAt: isoInstantSchema,
  })
  .strict();
export type ForensicLedgerNode = z.infer<typeof forensicLedgerNodeSchema>;

// presentFinancialAuditRow's details, minus nothing — none of them is free
// text — but with mode closed to the known posting modes.
export const forensicAuditDetailsSchema = z
  .object({
    allocationCount: z.number().int().nonnegative().optional(),
    installmentCount: z.number().int().nonnegative().optional(),
    downPayment: minorUnitsSchema.optional(),
    mode: z.enum(FORENSIC_POSTING_MODES).optional(),
    replacesCollectionId: uuidSchema.optional(),
  })
  .strict();

// One financial audit_logs row. Not here: note, the stated reason, ip,
// userAgent, oldValue/newValue themselves. requestId only in UUID form —
// X-Request-Id is client-supplied and may carry anything — otherwise null
// with requestIdWithheld.
export const forensicAuditRowSchema = z
  .object({
    auditId: z.string().regex(/^\d{1,20}$/),
    occurredAt: isoInstantSchema,
    action: financialAuditActionSchema,
    entityType: identifierSchema,
    entityId: uuidSchema,
    actorId: uuidSchema.nullable(),
    requestId: uuidSchema.nullable(),
    requestIdWithheld: z.boolean(),
    amount: minorUnitsSchema.nullable(),
    details: forensicAuditDetailsSchema,
  })
  .strict();
export type ForensicAuditRow = z.infer<typeof forensicAuditRowSchema>;

// ══════════ Chain replay (domain forensic/chains) ══════════

export const COLLECTION_CHAIN_ANOMALIES = ['MISSING_PREDECESSOR', 'FORKED_REPLACEMENT', 'REPLACEMENT_CYCLE'] as const;
export const collectionChainAnomalySchema = z
  .object({
    kind: z.enum(COLLECTION_CHAIN_ANOMALIES),
    collectionIds: z.array(uuidSchema).min(1),
  })
  .strict();
export type CollectionChainAnomaly = z.infer<typeof collectionChainAnomalySchema>;

// One replacement chain: the original first, then each correction in
// order. liveIds are the members not cancelled — normally exactly the last.
export const collectionChainSchema = z
  .object({
    rootId: uuidSchema,
    memberIds: z.array(uuidSchema).min(1),
    liveIds: z.array(uuidSchema),
  })
  .strict();
export type CollectionChain = z.infer<typeof collectionChainSchema>;

export const LEDGER_CHAIN_ANOMALIES = [
  'DANGLING_REVERSAL', // reversesId points at an entry that does not exist
  'DOUBLE_REVERSAL', // two entries reverse the same one
  'REVERSAL_NOT_MIRRORED', // the reversal's debit/credit/currency are not the original's, swapped
  'REVERSAL_WITHOUT_TARGET', // a REVERSAL entry with no reversesId, or a reversesId on a non-REVERSAL entry
] as const;
export const ledgerChainAnomalySchema = z
  .object({
    kind: z.enum(LEDGER_CHAIN_ANOMALIES),
    entryIds: z.array(uuidSchema).min(1),
  })
  .strict();
export type LedgerChainAnomaly = z.infer<typeof ledgerChainAnomalySchema>;

export const ledgerSourceGroupSchema = z
  .object({
    sourceType: identifierSchema,
    sourceId: uuidSchema,
    entryIds: z.array(uuidSchema).min(1),
    // Per currency: a source never mixes currencies, and money is never
    // summed across them.
    net: z.array(z.object({ currency: currencyCodeSchema, debit: minorUnitsSchema, credit: minorUnitsSchema }).strict()),
  })
  .strict();
export type LedgerSourceGroup = z.infer<typeof ledgerSourceGroupSchema>;

export const ledgerReversalLinkSchema = z.object({ reversalId: uuidSchema, reversesId: uuidSchema }).strict();

// ══════════ Deterministic rule hits (domain forensic/rules) ══════════

export const FORENSIC_RULES = [
  'CANCEL_REPOST_SAME_USER',
  'PERIOD_SHIFT_REPOST',
  'REPLACEMENT_AMOUNT_CHANGE',
  'ALLOCATION_DRIFT',
  'LEDGER_REVERSAL_ANOMALY',
] as const;
export type ForensicRule = (typeof FORENSIC_RULES)[number];

const severitySchema = z.enum(['WARNING', 'CRITICAL']);
// How a re-post is tied to the collection it replaced: a §17 correction
// (replacesId) or an unlinked cancel-then-post (CANCEL_REPOST_SAME_USER).
const repostLinkSchema = z.enum(['CORRECTION', 'UNLINKED_REPOST']);

export const ALLOCATION_DRIFT_KINDS = [
  'COLLECTION_ALLOCATION_SUM', // live collection: allocations + banked advances ≠ amount (0 for a down payment)
  'CANCELLED_NOT_NETTED', // cancelled collection: its allocations and their reversals do not sum to 0
  'ADVANCE_NOT_VOIDED', // cancelled collection: an advance banked from it is still spendable
  'INSTALLMENT_PAID_AMOUNT', // installment: paidAmount ≠ Σ its allocations
  'ADVANCE_OVERUSED', // advance: usedAmount > amount
] as const;

export const LEDGER_REVERSAL_ANOMALY_KINDS = [
  ...LEDGER_CHAIN_ANOMALIES,
  'UNREVERSED_CANCELLATION', // a cancelled collection whose COLLECTION credit was never reversed
  'REVERSED_LIVE_COLLECTION', // a live collection whose COLLECTION credit was reversed
] as const;

export const forensicRuleHitSchema = z.discriminatedUnion('rule', [
  z
    .object({
      rule: z.literal('CANCEL_REPOST_SAME_USER'),
      severity: severitySchema,
      cancelledCollectionId: uuidSchema,
      repostCollectionId: uuidSchema,
      actorId: uuidSchema,
      minutesApart: z.number().int().nonnegative(),
      // null when the two are in different currencies (never summed across them).
      amountDelta: signedMinorUnitsSchema.nullable(),
    })
    .strict(),
  z
    .object({
      rule: z.literal('PERIOD_SHIFT_REPOST'),
      severity: severitySchema,
      originalCollectionId: uuidSchema,
      repostCollectionId: uuidSchema,
      link: repostLinkSchema,
      fromPeriod: periodSchema,
      toPeriod: periodSchema,
      direction: z.enum(['EARLIER', 'LATER']),
    })
    .strict(),
  z
    .object({
      rule: z.literal('REPLACEMENT_AMOUNT_CHANGE'),
      severity: severitySchema,
      originalCollectionId: uuidSchema,
      repostCollectionId: uuidSchema,
      link: repostLinkSchema,
      originalAmount: minorUnitsSchema,
      repostAmount: minorUnitsSchema,
      // null when the two are in different currencies (never summed across them).
      amountDelta: signedMinorUnitsSchema.nullable(),
      currencyChanged: z.boolean(),
    })
    .strict(),
  z
    .object({
      rule: z.literal('ALLOCATION_DRIFT'),
      severity: severitySchema,
      kind: z.enum(ALLOCATION_DRIFT_KINDS),
      entityType: z.enum(['Collection', 'Installment', 'CustomerAdvance']),
      entityId: uuidSchema,
      expected: signedMinorUnitsSchema,
      actual: signedMinorUnitsSchema,
    })
    .strict(),
  z
    .object({
      rule: z.literal('LEDGER_REVERSAL_ANOMALY'),
      severity: severitySchema,
      kind: z.enum(LEDGER_REVERSAL_ANOMALY_KINDS),
      entryIds: z.array(uuidSchema),
      collectionId: uuidSchema.nullable(),
    })
    .strict(),
]);
export type ForensicRuleHit = z.infer<typeof forensicRuleHitSchema>;

// ForensicReport.ruleFlags.
export const forensicRuleFlagsSchema = z
  .object({
    rulesVersion: z.string().min(1),
    hits: z.array(forensicRuleHitSchema),
  })
  .strict();
export type ForensicRuleFlags = z.infer<typeof forensicRuleFlagsSchema>;

// ══════════ Tool inputs (what the model may ask for) ══════════

export const getFindingInputSchema = z.object({}).strict();

export const getCollectionChainInputSchema = z
  .object({
    fileId: uuidSchema,
    // Narrows the answer to this collection's replacement chain.
    collectionId: uuidSchema.optional(),
  })
  .strict();
export type GetCollectionChainInput = z.infer<typeof getCollectionChainInputSchema>;

export const getLedgerChainInputSchema = z.object({ fileId: uuidSchema }).strict();
export type GetLedgerChainInput = z.infer<typeof getLedgerChainInputSchema>;

// Exactly one of the two: an entity's own trail, or everything one request
// did (a correction is one request: cancel, post and correct rows).
export const getAuditTrailInputSchema = z
  .object({
    entityId: uuidSchema.optional(),
    requestId: uuidSchema.optional(),
  })
  .strict()
  .refine((v) => (v.entityId === undefined) !== (v.requestId === undefined), {
    message: 'Give exactly one of entityId or requestId',
  });
export type GetAuditTrailInput = z.infer<typeof getAuditTrailInputSchema>;

export const getCollectionChainOutputSchema = z
  .object({
    fileId: uuidSchema,
    collections: z.array(forensicCollectionNodeSchema),
    installments: z.array(forensicInstallmentNodeSchema),
    chains: z.array(collectionChainSchema),
    anomalies: z.array(collectionChainAnomalySchema),
  })
  .strict();
export type GetCollectionChainOutput = z.infer<typeof getCollectionChainOutputSchema>;

export const getLedgerChainOutputSchema = z
  .object({
    fileId: uuidSchema,
    entries: z.array(forensicLedgerNodeSchema),
    groups: z.array(ledgerSourceGroupSchema),
    reversals: z.array(ledgerReversalLinkSchema),
    anomalies: z.array(ledgerChainAnomalySchema),
  })
  .strict();
export type GetLedgerChainOutput = z.infer<typeof getLedgerChainOutputSchema>;

export const getAuditTrailOutputSchema = z
  .object({
    rows: z.array(forensicAuditRowSchema),
    truncated: z.boolean(),
  })
  .strict();
export type GetAuditTrailOutput = z.infer<typeof getAuditTrailOutputSchema>;

export const getFindingOutputSchema = z
  .object({
    finding: forensicFindingViewSchema,
    ruleHits: z.array(forensicRuleHitSchema),
  })
  .strict();
export type GetFindingOutput = z.infer<typeof getFindingOutputSchema>;

// ══════════ The model's report (submit_report) ══════════

export const FORENSIC_ROOT_CAUSES = [
  'DATA_ENTRY_ERROR',
  'CANCEL_REPOST_PATTERN',
  'CORRECTION_AMOUNT_CHANGE',
  'PERIOD_SHIFT',
  'ALLOCATION_DRIFT',
  'LEDGER_INCONSISTENCY',
  'SYSTEM_DEFECT',
  'INCONCLUSIVE',
] as const;
export const FORENSIC_CONFIDENCE = ['LOW', 'MEDIUM', 'HIGH'] as const;
export const FORENSIC_EVIDENCE_KINDS = ['COLLECTION', 'INSTALLMENT', 'ADVANCE', 'LEDGER_ENTRY', 'AUDIT_ROW'] as const;

export const forensicReportPayloadSchema = z
  .object({
    summary: z.string().trim().min(1).max(2000),
    rootCause: z.enum(FORENSIC_ROOT_CAUSES),
    confidence: z.enum(FORENSIC_CONFIDENCE),
    correlatedRequestIds: z.array(uuidSchema).max(20),
    evidence: z
      .array(
        z
          .object({
            kind: z.enum(FORENSIC_EVIDENCE_KINDS),
            // A UUID, or an audit row's numeric id.
            id: z.string().regex(/^(?:\d{1,20}|[0-9a-fA-F-]{36})$/),
          })
          .strict(),
      )
      .max(50),
  })
  .strict();
export type ForensicReportPayload = z.infer<typeof forensicReportPayloadSchema>;

// ══════════ GET /reconciliation/findings/:findingId/forensic-report ══════════

export const findingIdParamSchema = z.object({ findingId: uuidSchema });
export type FindingIdParamInput = z.infer<typeof findingIdParamSchema>;

export const FORENSIC_AI_STATUSES = ['DISABLED', 'SKIPPED', 'COMPLETED', 'NO_REPORT', 'BUDGET_EXHAUSTED', 'FAILED'] as const;
export type ForensicAiStatus = (typeof FORENSIC_AI_STATUSES)[number];

export type ForensicReportView = {
  finding: ForensicFindingView;
  report: {
    id: string;
    createdAt: string;
    rulesVersion: string;
    ruleHits: ForensicRuleHit[];
    aiStatus: ForensicAiStatus;
    narrative: string | null;
    rootCause: ForensicReportPayload['rootCause'] | null;
    confidence: ForensicReportPayload['confidence'] | null;
    correlatedRequestIds: string[];
    evidence: ForensicReportPayload['evidence'];
    modelId: string | null;
    promptVersion: string | null;
    inputTokens: number;
    outputTokens: number;
    steps: number;
  };
};
