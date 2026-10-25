import type Anthropic from '@anthropic-ai/sdk';
import { buildCollectionChains, buildLedgerChains, presentFinancialAuditRow, type ForensicRuleInput } from '@alacak-takip/domain';
import {
  FORENSIC_CONFIDENCE,
  FORENSIC_EVIDENCE_KINDS,
  FORENSIC_POSTING_MODES,
  FORENSIC_ROOT_CAUSES,
  forensicAuditRowSchema,
  getAuditTrailInputSchema,
  getAuditTrailOutputSchema,
  getCollectionChainInputSchema,
  getCollectionChainOutputSchema,
  getFindingInputSchema,
  getFindingOutputSchema,
  getLedgerChainInputSchema,
  getLedgerChainOutputSchema,
  type ForensicAuditRow,
  type ForensicRuleHit,
} from '@alacak-takip/shared';
import { z } from 'zod';

import type { AuditTrailFilter, ScopeAuditRow } from '../repositories/sql/forensic.repository.js';
import type { ForensicCase, ForensicScopeEntity } from '../services/forensicCase.js';













export const SUBMIT_REPORT_TOOL = 'submit_report';
export const AUDIT_TRAIL_LIMIT = 100;

const uuid = { type: 'string', format: 'uuid' } as const;

export const FORENSIC_TOOLS: Anthropic.Beta.BetaTool[] = [
  {
    name: 'get_finding',
    description:
      'Returns the reconciliation finding under investigation (check name, the record it is about, expected vs actual value, ' +
      "detection time) and the investigation scope (the customer's id and file ids), plus the deterministic rule hits already " +
      'computed for it. Takes no input.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
    strict: true,
  },
  {
    name: 'get_collection_chain',
    description:
      "Returns one in-scope file's collections (amount in kuruş minor units, paidAt, who posted and who cancelled them and when, " +
      'replacesId, allocations to installments, advances banked from them), its installments, and the replacement chains rebuilt ' +
      'from replacesId (original first, then each correction) with any chain anomalies. Give collectionId to narrow the answer to ' +
      "that collection's chain.",
    input_schema: {
      type: 'object',
      properties: { fileId: uuid, collectionId: uuid },
      required: ['fileId'],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: 'get_ledger_chain',
    description:
      "Returns one in-scope file's ledger entries (entry type, debit and credit in kuruş, source record, reversesId), " +
      'grouped by source record, with the reversal links and any reversal anomalies (dangling, double, not mirrored).',
    input_schema: { type: 'object', properties: { fileId: uuid }, required: ['fileId'], additionalProperties: false },
    strict: true,
  },
  {
    name: 'get_audit_trail',
    description:
      'Returns financial audit rows (posting, cancellation, correction, refund, advance application, plan activation) on in-scope ' +
      'records, oldest first: action, record, actor id, request id, amount. Give exactly one of entityId (that record’s trail) or ' +
      `requestId (everything one HTTP request did — a correction is one request). At most ${AUDIT_TRAIL_LIMIT} rows; truncated says if more exist.`,
    input_schema: {
      type: 'object',
      properties: { entityId: uuid, requestId: uuid },
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: SUBMIT_REPORT_TOOL,
    description:
      'Submits your finished forensic report and ends the investigation. Call it exactly once, when you are done. summary: 2–6 ' +
      'plain sentences in Turkish for an accountant, saying what happened and in what order, citing amounts in TL. evidence: ' +
      'the ids of the rows your conclusion rests on.',
    input_schema: {
      type: 'object',
      properties: {
        summary: { type: 'string' },
        rootCause: { type: 'string', enum: [...FORENSIC_ROOT_CAUSES] },
        confidence: { type: 'string', enum: [...FORENSIC_CONFIDENCE] },
        correlatedRequestIds: { type: 'array', items: uuid },
        evidence: {
          type: 'array',
          items: {
            type: 'object',
            properties: { kind: { type: 'string', enum: [...FORENSIC_EVIDENCE_KINDS] }, id: { type: 'string' } },
            required: ['kind', 'id'],
            additionalProperties: false,
          },
        },
      },
      required: ['summary', 'rootCause', 'confidence', 'correlatedRequestIds', 'evidence'],
      additionalProperties: false,
    },
    strict: true,
  },
];




export class ForensicToolError extends Error {
  constructor(
    public readonly code: 'INVALID_INPUT' | 'OUT_OF_SCOPE' | 'UNKNOWN_TOOL',
    message: string,
  ) {
    super(message);
    this.name = 'ForensicToolError';
  }
}

export type ForensicToolDeps = {
  findAuditRows: (scope: readonly ForensicScopeEntity[], filter: AuditTrailFilter, limit: number) => Promise<ScopeAuditRow[]>;
};

export type ForensicToolExecutor = (name: string, input: unknown) => Promise<unknown>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const postingModes: ReadonlySet<string> = new Set(FORENSIC_POSTING_MODES);

const parseInput = <T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, input: unknown): T => {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new ForensicToolError('INVALID_INPUT', parsed.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; '));
  }
  return parsed.data;
};




export const toForensicAuditRow = (r: ScopeAuditRow): ForensicAuditRow => {
  const shown = presentFinancialAuditRow({ action: r.action, newValue: r.newValue, note: null, entityAmount: r.entityAmount });
  const { mode, replacesCollectionId, ...counts } = shown.details;
  const requestIdIsUuid = r.requestId !== null && UUID.test(r.requestId);
  return forensicAuditRowSchema.parse({
    auditId: r.id.toString(),
    occurredAt: r.occurredAt.toISOString(),
    action: r.action,
    entityType: r.entityType,
    entityId: r.entityId,
    actorId: r.userId,
    requestId: requestIdIsUuid ? r.requestId : null,
    requestIdWithheld: r.requestId !== null && !requestIdIsUuid,
    amount: shown.amount === null ? null : shown.amount.toString(),
    details: {
      ...counts,
      ...(mode !== undefined && postingModes.has(mode) ? { mode } : {}),
      ...(replacesCollectionId !== undefined && UUID.test(replacesCollectionId) ? { replacesCollectionId } : {}),
    },
  });
};

export const createForensicToolExecutor = (
  forensicCase: ForensicCase,
  ruleHits: readonly ForensicRuleHit[],
  deps: ForensicToolDeps,
): ForensicToolExecutor => {
  const { scope } = forensicCase;

  const requireFile = (fileId: string): void => {
    if (scope === null || !scope.fileIds.has(fileId)) {
      throw new ForensicToolError('OUT_OF_SCOPE', 'fileId is not one of the investigation scope’s files');
    }
  };

  const collectionInputsOf = (fileId: string): ForensicRuleInput['collections'] =>
    forensicCase.ruleInput.collections.filter((c) => c.fileId === fileId);

  return async (name, input) => {
    switch (name) {
      case 'get_finding': {
        parseInput(getFindingInputSchema, input);
        return getFindingOutputSchema.parse({ finding: forensicCase.finding, ruleHits });
      }

      case 'get_collection_chain': {
        const { fileId, collectionId } = parseInput(getCollectionChainInputSchema, input);
        requireFile(fileId);
        const replay = buildCollectionChains(collectionInputsOf(fileId));
        let memberIds: ReadonlySet<string> | null = null;
        if (collectionId !== undefined) {
          const chain = replay.chains.find((c) => c.memberIds.includes(collectionId));
          const inLoop = replay.anomalies.some((a) => a.collectionIds.includes(collectionId));
          if (chain === undefined && !inLoop) {
            throw new ForensicToolError('OUT_OF_SCOPE', 'collectionId is not a collection of this file');
          }
          memberIds = new Set(chain?.memberIds ?? [collectionId]);
        }
        const keep = (id: string): boolean => memberIds === null || memberIds.has(id);
        return getCollectionChainOutputSchema.parse({
          fileId,
          collections: forensicCase.collections.filter((c) => c.fileId === fileId && keep(c.collectionId)),
          installments: forensicCase.installments.filter((i) => i.fileId === fileId).map(({ fileId: _file, ...node }) => node),
          chains: replay.chains.filter((c) => keep(c.rootId)),
          anomalies: replay.anomalies.filter((a) => a.collectionIds.some(keep)),
        });
      }

      case 'get_ledger_chain': {
        const { fileId } = parseInput(getLedgerChainInputSchema, input);
        requireFile(fileId);
        
        
        
        const collectionIds = new Set(collectionInputsOf(fileId).map((c) => c.id));
        const direct = new Set(
          forensicCase.ledger.filter((e) => e.fileId === fileId || (e.sourceType === 'Collection' && collectionIds.has(e.sourceId))).map((e) => e.entryId),
        );
        const linked = forensicCase.ledger.filter(
          (e) => direct.has(e.entryId) || (e.reversesId !== null && direct.has(e.reversesId)) || forensicCase.ledger.some((r) => direct.has(r.entryId) && r.reversesId === e.entryId),
        );
        const ids = new Set(linked.map((e) => e.entryId));
        const replay = buildLedgerChains(forensicCase.ruleInput.ledger.filter((e) => ids.has(e.id)));
        return getLedgerChainOutputSchema.parse({
          fileId,
          entries: linked,
          groups: replay.groups,
          reversals: replay.reversals,
          anomalies: replay.anomalies,
        });
      }

      case 'get_audit_trail': {
        const parsed = parseInput(getAuditTrailInputSchema, input);
        if (scope === null) {
          throw new ForensicToolError('OUT_OF_SCOPE', 'this finding has no investigation scope');
        }
        let filter: AuditTrailFilter;
        if (parsed.entityId !== undefined) {
          if (!scope.entityIds.has(parsed.entityId)) {
            throw new ForensicToolError('OUT_OF_SCOPE', 'entityId is not a record of the investigation scope');
          }
          filter = { entityId: parsed.entityId };
        } else if (parsed.requestId !== undefined) {
          
          
          filter = { requestId: parsed.requestId };
        } else {
          throw new ForensicToolError('INVALID_INPUT', 'Give exactly one of entityId or requestId');
        }
        const rows = await deps.findAuditRows(scope.entities, filter, AUDIT_TRAIL_LIMIT);
        return getAuditTrailOutputSchema.parse({
          rows: rows.slice(0, AUDIT_TRAIL_LIMIT).map(toForensicAuditRow),
          truncated: rows.length > AUDIT_TRAIL_LIMIT,
        });
      }

      default:
        throw new ForensicToolError('UNKNOWN_TOOL', `No tool named ${name}`);
    }
  };
};
