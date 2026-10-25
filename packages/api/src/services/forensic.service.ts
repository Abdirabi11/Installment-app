import { FORENSIC_RULES_VERSION, runForensicRules } from '@alacak-takip/domain';
import {
  forensicReportPayloadSchema,
  forensicRuleFlagsSchema,
  type ForensicAiStatus,
  type ForensicReportView,
} from '@alacak-takip/shared';

import { FORENSIC_PROMPT_VERSION, runForensicAgent, type ForensicAgentConfig, type ForensicAgentOutcome } from '../ai/forensicAgent.js';
import { createForensicToolExecutor } from '../ai/forensicTools.js';
import { logWithContext } from '../observability/logger.js';
import {
  findFindingsWithoutReport,
  findForensicReportByFinding,
  findScopeAuditRows,
  insertForensicReport,
  type ForensicReportInsert,
} from '../repositories/sql/forensic.repository.js';
import { NotFoundError } from '../security/errors.js';
import { loadForensicCase } from './forensicCase.js';






export type ForensicRunDeps = {
  
  ai: ForensicAgentConfig | null;
  repostWindowMinutes: number;
  
  
  isFinalAttempt: boolean;
};

export type ForensicRunResult = { reportId: string; aiStatus: string; created: boolean };


export class ForensicRetryableError extends Error {
  constructor(reason: string) {
    super(`forensic AI step failed transiently: ${reason}`);
    this.name = 'ForensicRetryableError';
  }
}

const aiColumns = (outcome: ForensicAgentOutcome): Partial<ForensicReportInsert> & { aiStatus: ForensicAiStatus } => {
  const usage = { modelId: outcome.model, promptVersion: FORENSIC_PROMPT_VERSION, inputTokens: outcome.inputTokens, outputTokens: outcome.outputTokens, steps: outcome.steps };
  if (outcome.status !== 'COMPLETED') {
    return { ...usage, aiStatus: outcome.status };
  }
  const p = outcome.payload;
  return {
    ...usage,
    aiStatus: 'COMPLETED',
    narrative: p.summary,
    rootCause: p.rootCause,
    confidence: p.confidence,
    correlatedRequestIds: p.correlatedRequestIds,
    evidence: p.evidence,
  };
};

export const runForensicForFinding = async (findingId: string, deps: ForensicRunDeps): Promise<ForensicRunResult> => {
  
  const existing = await findForensicReportByFinding(findingId);
  if (existing) {
    return { reportId: existing.id, aiStatus: existing.aiStatus, created: false };
  }

  const forensicCase = await loadForensicCase(findingId);
  const hits = runForensicRules(forensicCase.ruleInput, { repostWindowMinutes: deps.repostWindowMinutes });
  const ruleFlags = forensicRuleFlagsSchema.parse({ rulesVersion: FORENSIC_RULES_VERSION, hits });

  let ai: Partial<ForensicReportInsert> & { aiStatus: ForensicAiStatus };
  if (deps.ai === null) {
    ai = { aiStatus: 'DISABLED' };
  } else if (forensicCase.checkName === 'INSTALLMENT_STATUS' || forensicCase.scope === null) {
    
    
    ai = { aiStatus: 'SKIPPED' };
  } else {
    const executor = createForensicToolExecutor(forensicCase, hits, { findAuditRows: findScopeAuditRows });
    const outcome = await runForensicAgent(deps.ai, { finding: forensicCase.finding, ruleHits: hits }, executor);
    if (outcome.status === 'FAILED' && outcome.retryable && !deps.isFinalAttempt) {
      throw new ForensicRetryableError(outcome.reason);
    }
    ai = aiColumns(outcome);
  }

  const result = await insertForensicReport({
    findingId,
    rulesVersion: FORENSIC_RULES_VERSION,
    ruleFlags,
    correlatedRequestIds: [],
    ...ai,
  });
  logWithContext('info', 'forensic report recorded', {
    findingId,
    checkName: forensicCase.checkName,
    ruleHits: hits.length,
    aiStatus: result.aiStatus,
    created: result.created,
  });
  return { reportId: result.id, aiStatus: result.aiStatus, created: result.created };
};




export const FORENSIC_ENQUEUE_BATCH = 500;

export const enqueueForensicForOpenFindings = async (enqueue: (findingId: string) => Promise<void>): Promise<number> => {
  const ids = await findFindingsWithoutReport(FORENSIC_ENQUEUE_BATCH);
  for (const id of ids) await enqueue(id);
  return ids.length;
};


export const getForensicReport = async (findingId: string): Promise<ForensicReportView> => {
  const report = await findForensicReportByFinding(findingId);
  if (!report) {
    throw new NotFoundError('No forensic report for this finding yet');
  }
  const { finding } = await loadForensicCase(findingId);
  const flags = forensicRuleFlagsSchema.parse(report.ruleFlags);
  const evidence = report.evidence === null ? [] : forensicReportPayloadSchema.shape.evidence.parse(report.evidence);
  return {
    finding,
    report: {
      id: report.id,
      createdAt: report.createdAt.toISOString(),
      rulesVersion: report.rulesVersion,
      ruleHits: flags.hits,
      aiStatus: report.aiStatus,
      narrative: report.narrative,
      rootCause: report.rootCause === null ? null : forensicReportPayloadSchema.shape.rootCause.parse(report.rootCause),
      confidence: report.confidence === null ? null : forensicReportPayloadSchema.shape.confidence.parse(report.confidence),
      correlatedRequestIds: report.correlatedRequestIds,
      evidence,
      modelId: report.modelId,
      promptVersion: report.promptVersion,
      inputTokens: report.inputTokens,
      outputTokens: report.outputTokens,
      steps: report.steps,
    },
  };
};
