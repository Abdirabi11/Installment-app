import { randomUUID } from 'node:crypto';

import type Anthropic from '@anthropic-ai/sdk';
import {
  forensicCollectionNodeSchema,
  forensicReportPayloadSchema,
  getCollectionChainInputSchema,
  getLedgerChainInputSchema,
  type ForensicRuleHit,
} from '@alacak-takip/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { setupHarness, type Harness } from './support/moneyHarness.js';
import { uniqueTestPhone } from './support/identity.js';

// §12.4 Adli Muhasebe against the real test database: the case loader, the
// deterministic rules, the allowlisted tools, the agent loop (with a
// scripted fake of the Anthropic client — no suite reaches a provider), the
// append-only report and the read endpoint.
//
// The fixture is a customer whose rows carry personal data and free text in
// every column that may hold it (PLANTED_* below). Every tool response is
// checked for them: none may appear.
//
// ForensicReport rows are append-only and keep their findings (ON DELETE
// RESTRICT), so the findings and reports this suite writes stay in the test
// database, like the audit_logs rows every suite leaves. The fixture's own
// business rows are deleted afterwards.

let h: Harness;
let svc: typeof import('../src/services/forensic.service.js');
let caseMod: typeof import('../src/services/forensicCase.js');
let tools: typeof import('../src/ai/forensicTools.js');
let repo: typeof import('../src/repositories/sql/forensic.repository.js');

const PLANTED_NAME = 'PLANTED Ayşe Yılmaz';
const PLANTED_TCKN = '98765432109';
const PLANTED_IP = '10.9.8.7';
const PLANTED_STRINGS = ['PLANTED', PLANTED_TCKN, PLANTED_IP];
let plantedPhone: string;

const AGENT = randomUUID();
const MANAGER = randomUUID();
const REQ_POST_C1 = randomUUID();
const REQ_CORRECT_C3 = randomUUID();
const T = Date.UTC(2026, 9, 10, 9, 0, 0);
const MIN = 60_000;

type Fixture = {
  branchId: string;
  customerId: string;
  fileId: string;
  otherFileId: string; // another customer's file — out of scope
  installmentId: string;
  c1: string; // cancelled by AGENT …
  c2: string; // … and re-posted unlinked 5 minutes later, 100 TL less, into September
  c3: string; // cancelled by MANAGER and formally corrected …
  c4: string; // … by c4, 100 TL less
  ledgerC3Credit: string; // never reversed
};
let fx: Fixture;

const day = (iso: string): Date => new Date(`${iso}T00:00:00.000Z`);

beforeAll(async () => {
  h = await setupHarness('FORENSIC');
  svc = await import('../src/services/forensic.service.js');
  caseMod = await import('../src/services/forensicCase.js');
  tools = await import('../src/ai/forensicTools.js');
  repo = await import('../src/repositories/sql/forensic.repository.js');
  const p = h.prisma;

  const branch = await p.branch.create({ data: { code: `${h.tag}-FX`, name: `${h.tag} Forensic` } });
  plantedPhone = uniqueTestPhone();
  const customer = await p.customer.create({
    data: {
      customerNo: `${h.tag}-FC`,
      type: 'INDIVIDUAL',
      fullName: PLANTED_NAME,
      phone: plantedPhone,
      email: 'planted.person@example.com',
      address: 'PLANTED Bağdat Caddesi 1',
      notes: `PLANTED customer note ${PLANTED_TCKN}`,
      branchId: branch.id,
    },
  });
  const other = await p.customer.create({
    data: { customerNo: `${h.tag}-FO`, type: 'INDIVIDUAL', fullName: `${h.tag} Other`, phone: uniqueTestPhone(), branchId: branch.id },
  });
  const file = await p.receivableFile.create({
    data: { fileNo: `${h.tag}-FF`, customerId: customer.id, branchId: branch.id, type: 'TEDAVI', currency: 'TRY', totalAmount: '5000.00', downPayment: '0.00', status: 'ACTIVE' },
  });
  const otherFile = await p.receivableFile.create({
    data: { fileNo: `${h.tag}-FO`, customerId: other.id, branchId: branch.id, type: 'TEDAVI', currency: 'TRY', totalAmount: '100.00', downPayment: '0.00', status: 'ACTIVE' },
  });
  const plan = await p.installmentPlan.create({
    data: { fileId: file.id, version: 1, planType: 'EQUAL', intervalType: 'MONTHLY', installmentCount: 1, status: 'ACTIVE', activatedAt: new Date(T) },
  });
  // 900 + 400 is really allocated (c1 and c3 net to zero); the cache says 1.350.
  const installment = await p.installment.create({
    data: { planId: plan.id, seq: 1, dueDate: day('2026-10-15'), amount: '5000.00', paidAmount: '1350.00', status: 'PARTIAL' },
  });

  let receipt = 0;
  const makeCollection = async (data: {
    amount: string;
    paidAt: string;
    createdAt: number;
    createdById: string;
    cancelledAt?: number;
    cancelledById?: string;
    replacesId?: string;
  }) => {
    const c = await p.collection.create({
      data: {
        receiptNo: `${h.tag}-R${++receipt}`,
        fileId: file.id,
        customerId: customer.id,
        amount: data.amount,
        currency: 'TRY',
        paidAt: day(data.paidAt),
        method: 'EFT',
        description: `PLANTED description — havale ${PLANTED_NAME} TR12 0006 1000 0000 1234 5678 90`,
        createdById: data.createdById,
        createdAt: new Date(data.createdAt),
        ...(data.cancelledAt !== undefined
          ? { cancelledAt: new Date(data.cancelledAt), cancelledById: data.cancelledById ?? null, cancellationNote: `PLANTED cancel note ${PLANTED_TCKN}` }
          : {}),
        ...(data.replacesId !== undefined ? { replacesId: data.replacesId } : {}),
      },
    });
    await p.collectionAllocation.create({ data: { collectionId: c.id, installmentId: installment.id, amount: data.amount } });
    if (data.cancelledAt !== undefined) {
      await p.collectionAllocation.create({ data: { collectionId: c.id, installmentId: installment.id, amount: `-${data.amount}`, isReversal: true } });
    }
    return c.id;
  };

  const c1 = await makeCollection({ amount: '1000.00', paidAt: '2026-10-10', createdAt: T, createdById: AGENT, cancelledAt: T + 10 * MIN, cancelledById: AGENT });
  const c3 = await makeCollection({ amount: '500.00', paidAt: '2026-10-10', createdAt: T + MIN, createdById: MANAGER, cancelledAt: T + 20 * MIN, cancelledById: MANAGER });
  const c2 = await makeCollection({ amount: '900.00', paidAt: '2026-09-30', createdAt: T + 15 * MIN, createdById: AGENT });
  const c4 = await makeCollection({ amount: '400.00', paidAt: '2026-10-10', createdAt: T + 20 * MIN, createdById: MANAGER, replacesId: c3 });

  const ledger = async (data: { sourceId: string; entryType: 'COLLECTION' | 'REVERSAL'; amount: string; reversesId?: string; at: number }) =>
    (
      await p.ledgerEntry.create({
        data: {
          customerId: customer.id,
          fileId: file.id,
          entryDate: new Date(data.at),
          entryType: data.entryType,
          ...(data.entryType === 'COLLECTION' ? { credit: data.amount } : { debit: data.amount }),
          currency: 'TRY',
          description: `PLANTED ledger text: ${PLANTED_NAME}`,
          sourceType: 'Collection',
          sourceId: data.sourceId,
          ...(data.reversesId !== undefined ? { reversesId: data.reversesId, createdAt: new Date(data.at) } : { createdAt: new Date(data.at) }),
        },
      })
    ).id;
  const l1 = await ledger({ sourceId: c1, entryType: 'COLLECTION', amount: '1000.00', at: T });
  await ledger({ sourceId: c1, entryType: 'REVERSAL', amount: '1000.00', reversesId: l1, at: T + 10 * MIN });
  const l3 = await ledger({ sourceId: c3, entryType: 'COLLECTION', amount: '500.00', at: T + MIN });
  await ledger({ sourceId: c2, entryType: 'COLLECTION', amount: '900.00', at: T + 15 * MIN });
  await ledger({ sourceId: c4, entryType: 'COLLECTION', amount: '400.00', at: T + 20 * MIN });

  // audit_logs as the services write them, with every free-text and
  // personal field filled. The customer.update row shares a request id with
  // a financial row and must still never be returned.
  const audit = (data: { action: string; entityType: string; entityId: string; userId: string; requestId: string; at: number; newValue: object; note?: string }) =>
    p.auditLog.create({
      data: {
        occurredAt: new Date(data.at),
        userId: data.userId,
        action: data.action,
        entityType: data.entityType,
        entityId: data.entityId,
        newValue: data.newValue,
        oldValue: { fullName: PLANTED_NAME, phone: plantedPhone },
        ip: PLANTED_IP,
        userAgent: 'PLANTED-UA Mozilla/5.0',
        requestId: data.requestId,
        note: data.note ?? `PLANTED audit note ${PLANTED_TCKN}`,
      },
    });
  await audit({ action: 'collection.post', entityType: 'Collection', entityId: c1, userId: AGENT, requestId: REQ_POST_C1, at: T, newValue: { fileId: file.id, amount: '100000', mode: 'AUTO', allocations: [{ installmentId: installment.id, amount: '100000' }] } });
  await audit({ action: 'customer.update', entityType: 'Customer', entityId: customer.id, userId: AGENT, requestId: REQ_POST_C1, at: T, newValue: { fullName: PLANTED_NAME, phone: plantedPhone } });
  await audit({ action: 'collection.cancel', entityType: 'Collection', entityId: c1, userId: AGENT, requestId: randomUUID(), at: T + 10 * MIN, newValue: { reason: `PLANTED reason ${PLANTED_TCKN}`, reversedAllocations: [{ installmentId: installment.id, amount: '100000' }] } });
  // A client-chosen X-Request-Id: free text, so it must be withheld.
  await audit({ action: 'collection.post', entityType: 'Collection', entityId: c2, userId: AGENT, requestId: `PLANTED-request ${PLANTED_NAME}`, at: T + 15 * MIN, newValue: { fileId: file.id, amount: '90000', mode: 'PLANTED-MODE', allocations: [] } });
  await audit({ action: 'collection.cancel', entityType: 'Collection', entityId: c3, userId: MANAGER, requestId: REQ_CORRECT_C3, at: T + 20 * MIN, newValue: { reason: 'PLANTED correction reason', reversedAllocations: [{ installmentId: installment.id, amount: '50000' }] } });
  await audit({ action: 'collection.post', entityType: 'Collection', entityId: c4, userId: MANAGER, requestId: REQ_CORRECT_C3, at: T + 20 * MIN, newValue: { fileId: file.id, amount: '40000', mode: 'MANUAL', replacesId: c3, allocations: [] } });
  await audit({ action: 'collection.correct', entityType: 'Collection', entityId: c4, userId: MANAGER, requestId: REQ_CORRECT_C3, at: T + 20 * MIN, newValue: { replacesId: c3, reason: `PLANTED correct reason ${PLANTED_NAME}` } });

  fx = { branchId: branch.id, customerId: customer.id, fileId: file.id, otherFileId: otherFile.id, installmentId: installment.id, c1, c2, c3, c4, ledgerC3Credit: l3 };
}, 60_000);

afterAll(async () => {
  const p = h.prisma;
  const collectionIds = [fx.c1, fx.c2, fx.c3, fx.c4];
  await p.collectionAllocation.deleteMany({ where: { collectionId: { in: collectionIds } } });
  await p.ledgerEntry.deleteMany({ where: { customerId: fx.customerId } });
  await p.collection.updateMany({ where: { id: { in: collectionIds } }, data: { replacesId: null } });
  await p.collection.deleteMany({ where: { id: { in: collectionIds } } });
  await p.installment.deleteMany({ where: { id: fx.installmentId } });
  await p.installmentPlan.deleteMany({ where: { fileId: fx.fileId } });
  await p.receivableFile.deleteMany({ where: { id: { in: [fx.fileId, fx.otherFileId] } } });
  await p.customer.deleteMany({ where: { branchId: fx.branchId } });
  await p.branch.delete({ where: { id: fx.branchId } });
  await h.close();
});

const newFinding = (data: { checkName: string; entityType: string; entityId: string; expected?: string; actual?: string }) =>
  h.prisma.reconciliationFinding.create({ data: { expected: '0', actual: '1', ...data } });

const NO_AI = { ai: null, repostWindowMinutes: 30, isFinalAttempt: true } as const;

const expectNoPlantedData = (value: unknown): void => {
  const json = JSON.stringify(value);
  for (const s of [...PLANTED_STRINGS, plantedPhone, 'Yılmaz', 'planted.person', 'Mozilla']) {
    expect(json, `leaked "${s}"`).not.toContain(s);
  }
};

describe('(a) deterministic rules on the real rows', () => {
  it('records exactly the expected rule hits with aiStatus DISABLED, once', async () => {
    const finding = await newFinding({ checkName: 'INSTALLMENT_PAID_AMOUNT', entityType: 'Installment', entityId: fx.installmentId, expected: '135000', actual: '130000' });
    const first = await svc.runForensicForFinding(finding.id, NO_AI);
    expect(first).toMatchObject({ aiStatus: 'DISABLED', created: true });

    const report = await h.prisma.forensicReport.findUniqueOrThrow({ where: { findingId: finding.id } });
    expect(report.rulesVersion).toBe('forensic-rules/v1');
    expect(report.modelId).toBeNull();
    expect(report.steps).toBe(0);
    const hits = (report.ruleFlags as { hits: ForensicRuleHit[] }).hits;
    const expected: ForensicRuleHit[] = [
      { rule: 'CANCEL_REPOST_SAME_USER', severity: 'WARNING', cancelledCollectionId: fx.c1, repostCollectionId: fx.c2, actorId: AGENT, minutesApart: 5, amountDelta: '-10000' },
      { rule: 'PERIOD_SHIFT_REPOST', severity: 'CRITICAL', originalCollectionId: fx.c1, repostCollectionId: fx.c2, link: 'UNLINKED_REPOST', fromPeriod: '2026-10', toPeriod: '2026-09', direction: 'EARLIER' },
      { rule: 'REPLACEMENT_AMOUNT_CHANGE', severity: 'WARNING', originalCollectionId: fx.c1, repostCollectionId: fx.c2, link: 'UNLINKED_REPOST', originalAmount: '100000', repostAmount: '90000', amountDelta: '-10000', currencyChanged: false },
      { rule: 'REPLACEMENT_AMOUNT_CHANGE', severity: 'WARNING', originalCollectionId: fx.c3, repostCollectionId: fx.c4, link: 'CORRECTION', originalAmount: '50000', repostAmount: '40000', amountDelta: '-10000', currencyChanged: false },
      { rule: 'ALLOCATION_DRIFT', severity: 'CRITICAL', kind: 'INSTALLMENT_PAID_AMOUNT', entityType: 'Installment', entityId: fx.installmentId, expected: '130000', actual: '135000' },
      { rule: 'LEDGER_REVERSAL_ANOMALY', severity: 'CRITICAL', kind: 'UNREVERSED_CANCELLATION', entryIds: [fx.ledgerC3Credit], collectionId: fx.c3 },
    ];
    expect(hits).toHaveLength(expected.length);
    expect(hits).toEqual(expect.arrayContaining(expected));
    expectNoPlantedData(report);

    // A retried job finds the report and writes nothing.
    const again = await svc.runForensicForFinding(finding.id, NO_AI);
    expect(again).toEqual({ reportId: first.reportId, aiStatus: 'DISABLED', created: false });
    expect(await h.prisma.forensicReport.count({ where: { findingId: finding.id } })).toBe(1);
  });

  it('honours the repost window from config', async () => {
    const finding = await newFinding({ checkName: 'COLLECTION_ALLOCATION_SUM', entityType: 'Collection', entityId: fx.c2 });
    await svc.runForensicForFinding(finding.id, { ...NO_AI, repostWindowMinutes: 4 });
    const report = await h.prisma.forensicReport.findUniqueOrThrow({ where: { findingId: finding.id } });
    const rules = (report.ruleFlags as { hits: ForensicRuleHit[] }).hits.map((x) => x.rule);
    expect(rules).not.toContain('CANCEL_REPOST_SAME_USER');
    expect(rules).toContain('REPLACEMENT_AMOUNT_CHANGE'); // the formal correction is still there
  });

  it('keeps reports append-only and their findings undeletable', async () => {
    const finding = await newFinding({ checkName: 'COLLECTION_ALLOCATION_SUM', entityType: 'Collection', entityId: fx.c4 });
    const { reportId } = await svc.runForensicForFinding(finding.id, NO_AI);
    await expect(h.prisma.forensicReport.update({ where: { id: reportId }, data: { narrative: 'rewritten' } })).rejects.toThrow(/append-only/);
    await expect(h.prisma.forensicReport.delete({ where: { id: reportId } })).rejects.toThrow(/append-only/);
    await expect(h.prisma.reconciliationFinding.delete({ where: { id: finding.id } })).rejects.toThrow();
    // A racing duplicate loses on the unique key and gets the winner back.
    const dup = await repo.insertForensicReport({ findingId: finding.id, rulesVersion: 'x', ruleFlags: { rulesVersion: 'x', hits: [] }, aiStatus: 'DISABLED', correlatedRequestIds: [] });
    expect(dup).toEqual({ id: reportId, aiStatus: 'DISABLED', created: false });
  });

  it('reports a finding whose record is gone with no scope and no hits', async () => {
    const finding = await newFinding({ checkName: 'COLLECTION_ALLOCATION_SUM', entityType: 'Collection', entityId: randomUUID() });
    const loaded = await caseMod.loadForensicCase(finding.id);
    expect(loaded.scope).toBeNull();
    expect(loaded.finding.scope).toBeNull();
    const fakeClient = { create: () => Promise.reject(new Error('must not be called')) };
    const result = await svc.runForensicForFinding(finding.id, { ...NO_AI, ai: { client: fakeClient, model: 'claude-opus-5-5', maxSteps: 3, maxTokens: 50_000 } });
    expect(result.aiStatus).toBe('SKIPPED');
  });
});

describe('(b) tools never return free text or personal data', () => {
  const executorFor = async (entityId: string) => {
    const finding = await newFinding({ checkName: 'COLLECTION_ALLOCATION_SUM', entityType: 'Collection', entityId });
    const forensicCase = await caseMod.loadForensicCase(finding.id);
    return tools.createForensicToolExecutor(forensicCase, [], { findAuditRows: repo.findScopeAuditRows });
  };

  it('strips every planted field from every tool response', async () => {
    const exec = await executorFor(fx.c1);
    const responses = [
      await exec('get_finding', {}),
      await exec('get_collection_chain', { fileId: fx.fileId }),
      await exec('get_collection_chain', { fileId: fx.fileId, collectionId: fx.c3 }),
      await exec('get_ledger_chain', { fileId: fx.fileId }),
      await exec('get_audit_trail', { entityId: fx.c1 }),
      await exec('get_audit_trail', { entityId: fx.c2 }),
      await exec('get_audit_trail', { requestId: REQ_POST_C1 }),
      await exec('get_audit_trail', { requestId: REQ_CORRECT_C3 }),
    ];
    for (const r of responses) expectNoPlantedData(r);
  });

  it('returns the financial trail by request, without the non-financial row that shares it', async () => {
    const exec = await executorFor(fx.c1);
    const byRequest = (await exec('get_audit_trail', { requestId: REQ_POST_C1 })) as { rows: Array<{ action: string; entityId: string; amount: string | null; details: object }> };
    expect(byRequest.rows.map((r) => [r.action, r.entityId, r.amount])).toEqual([['collection.post', fx.c1, '100000']]);
    expect(byRequest.rows[0]?.details).toEqual({ allocationCount: 1, mode: 'AUTO' });

    const correction = (await exec('get_audit_trail', { requestId: REQ_CORRECT_C3 })) as { rows: Array<{ action: string; amount: string | null; details: object }> };
    expect(correction.rows.map((r) => r.action).sort()).toEqual(['collection.cancel', 'collection.correct', 'collection.post']);
    // collection.cancel / .correct carry the collection's own amount.
    expect(correction.rows.find((r) => r.action === 'collection.cancel')?.amount).toBe('50000');
    expect(correction.rows.find((r) => r.action === 'collection.correct')?.details).toEqual({ replacesCollectionId: fx.c3 });
  });

  it('withholds a request id that is not a UUID, and drops an unknown posting mode', async () => {
    const exec = await executorFor(fx.c2);
    const trail = (await exec('get_audit_trail', { entityId: fx.c2 })) as { rows: Array<{ requestId: string | null; requestIdWithheld: boolean; details: object }> };
    expect(trail.rows).toHaveLength(1);
    expect(trail.rows[0]).toMatchObject({ requestId: null, requestIdWithheld: true, details: {} });
  });

  it('refuses ids outside the investigation scope', async () => {
    const exec = await executorFor(fx.c1);
    await expect(exec('get_collection_chain', { fileId: fx.otherFileId })).rejects.toMatchObject({ code: 'OUT_OF_SCOPE' });
    await expect(exec('get_ledger_chain', { fileId: fx.otherFileId })).rejects.toMatchObject({ code: 'OUT_OF_SCOPE' });
    await expect(exec('get_collection_chain', { fileId: fx.fileId, collectionId: randomUUID() })).rejects.toMatchObject({ code: 'OUT_OF_SCOPE' });
    // The customer itself is not an audit entity of the scope: its
    // customer.update rows carry names and phones.
    await expect(exec('get_audit_trail', { entityId: fx.customerId })).rejects.toMatchObject({ code: 'OUT_OF_SCOPE' });
    // A request id with no rows on the scope's records returns nothing.
    expect(await exec('get_audit_trail', { requestId: randomUUID() })).toEqual({ rows: [], truncated: false });
  });

  it('rejects malformed input and unknown tools as model-readable errors', async () => {
    const exec = await executorFor(fx.c1);
    await expect(exec('get_collection_chain', { fileId: 'not-a-uuid' })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(exec('get_collection_chain', { fileId: fx.fileId, note: 'x' })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(exec('get_audit_trail', { entityId: fx.c1, requestId: REQ_POST_C1 })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(exec('get_audit_trail', {})).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(exec('delete_everything', {})).rejects.toMatchObject({ code: 'UNKNOWN_TOOL' });
  });

  it('fails closed on a key outside the allowlist', async () => {
    const exec = await executorFor(fx.c1);
    const chain = (await exec('get_collection_chain', { fileId: fx.fileId })) as { collections: unknown[] };
    const node = chain.collections[0] as Record<string, unknown>;
    expect(() => forensicCollectionNodeSchema.parse({ ...node, description: 'PLANTED' })).toThrow();
    expect(() => forensicCollectionNodeSchema.parse({ ...node, cancellationNote: 'PLANTED' })).toThrow();
  });

  it('declares the same fields to the API as the Zod schemas enforce', () => {
    const declared = (name: string) => Object.keys(tools.FORENSIC_TOOLS.find((t) => t.name === name)?.input_schema.properties ?? {}).sort();
    expect(declared('get_finding')).toEqual([]);
    expect(declared('get_collection_chain')).toEqual(Object.keys(getCollectionChainInputSchema.shape).sort());
    expect(declared('get_ledger_chain')).toEqual(Object.keys(getLedgerChainInputSchema.shape).sort());
    expect(declared('get_audit_trail')).toEqual(['entityId', 'requestId']);
    expect(declared('submit_report')).toEqual(Object.keys(forensicReportPayloadSchema.shape).sort());
    for (const t of tools.FORENSIC_TOOLS) {
      expect(t.strict).toBe(true);
      expect(t.input_schema['additionalProperties']).toBe(false);
    }
  });
});

// ══════════ (c) the agent loop, with a scripted Anthropic client ══════════

type Block = Record<string, unknown>;
const message = (content: Block[], stopReason: string, usage = { input_tokens: 1200, output_tokens: 300 }) =>
  ({
    id: `msg_${randomUUID()}`,
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-5',
    content,
    stop_reason: stopReason,
    stop_sequence: null,
    usage: { ...usage, cache_creation_input_tokens: 100, cache_read_input_tokens: 400 },
  }) as unknown as Anthropic.Beta.Messages.BetaMessage;
const toolUse = (name: string, input: object): Block => ({ type: 'tool_use', id: `toolu_${randomUUID()}`, name, input });

const scripted = (responses: Array<Anthropic.Beta.Messages.BetaMessage | Error>) => {
  const requests: Array<Record<string, unknown>> = [];
  const client = {
    create: async (params: Anthropic.Beta.Messages.MessageCreateParamsNonStreaming) => {
      // Snapshot: the loop keeps appending to the same messages array.
      requests.push(JSON.parse(JSON.stringify(params)) as Record<string, unknown>);
      const next = responses.shift();
      if (next === undefined) throw new Error('scripted client ran out of responses');
      if (next instanceof Error) throw next;
      return next;
    },
  };
  return { client, requests };
};

const VALID_REPORT = {
  summary: 'Tahsilat aynı kullanıcı tarafından iptal edilip 5 dakika sonra 100 TL eksik ve Eylül tarihli olarak yeniden girildi.',
  rootCause: 'CANCEL_REPOST_PATTERN',
  confidence: 'HIGH',
  correlatedRequestIds: [REQ_POST_C1],
  evidence: [
    { kind: 'COLLECTION', id: '' }, // filled per test
  ],
};

describe('(c) the agent loop records its report', () => {
  const aiDeps = (client: { create: (p: Anthropic.Beta.Messages.MessageCreateParamsNonStreaming) => Promise<Anthropic.Beta.Messages.BetaMessage> }, over: { maxSteps?: number; maxTokens?: number; isFinalAttempt?: boolean } = {}) => ({
    ai: { client, model: 'claude-opus-5-5', maxSteps: over.maxSteps ?? 6, maxTokens: over.maxTokens ?? 100_000 },
    repostWindowMinutes: 30,
    isFinalAttempt: over.isFinalAttempt ?? true,
  });

  it('runs the tools the model asks for and stores the submitted report', async () => {
    const finding = await newFinding({ checkName: 'COLLECTION_ALLOCATION_SUM', entityType: 'Collection', entityId: fx.c2 });
    const report = { ...VALID_REPORT, evidence: [{ kind: 'COLLECTION', id: fx.c1 }, { kind: 'COLLECTION', id: fx.c2 }] };
    const { client, requests } = scripted([
      message([{ type: 'thinking', thinking: '', signature: 'sig' }, toolUse('get_collection_chain', { fileId: fx.fileId })], 'tool_use'),
      message([toolUse('get_audit_trail', { requestId: REQ_POST_C1 }), toolUse('get_ledger_chain', { fileId: fx.otherFileId })], 'tool_use'),
      message([toolUse('submit_report', report)], 'tool_use'),
    ]);

    const result = await svc.runForensicForFinding(finding.id, aiDeps(client));
    expect(result).toMatchObject({ aiStatus: 'COMPLETED', created: true });

    const row = await h.prisma.forensicReport.findUniqueOrThrow({ where: { findingId: finding.id } });
    expect(row).toMatchObject({
      aiStatus: 'COMPLETED',
      narrative: report.summary,
      rootCause: 'CANCEL_REPOST_PATTERN',
      confidence: 'HIGH',
      correlatedRequestIds: [REQ_POST_C1],
      evidence: report.evidence,
      modelId: 'claude-opus-5-5',
      promptVersion: 'forensic-agent/v1',
      steps: 3,
      inputTokens: 3 * (1200 + 100 + 400),
      outputTokens: 3 * 300,
    });
    expect((row.ruleFlags as { hits: unknown[] }).hits.length).toBeGreaterThan(0);

    // What the model was sent: the allowlisted finding first, then each
    // tool's result in one user message per turn — including the
    // OUT_OF_SCOPE refusal as an is_error result — and never planted data.
    expect(requests).toHaveLength(3);
    for (const r of requests) {
      expectNoPlantedData(r);
      expect(r).toMatchObject({ model: 'claude-opus-5-5', tool_choice: { type: 'auto' }, output_config: { effort: 'high' }, fallbacks: 'default', betas: ['server-side-fallback-2026-07-01'] });
    }
    const lastMessages = requests[2]?.['messages'] as Array<{ role: string; content: unknown }>;
    expect(lastMessages.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant', 'user']);
    // The thinking block went back unchanged (the history is append-only).
    expect(JSON.stringify(lastMessages[1])).toContain('"signature":"sig"');
    const secondResults = lastMessages[4]?.content as Array<{ type: string; is_error?: boolean; content: string }>;
    expect(secondResults).toHaveLength(2);
    expect(secondResults[0]?.is_error).toBeUndefined();
    expect(secondResults[0]?.content).toContain('collection.post');
    expect(secondResults[1]).toMatchObject({ is_error: true });
    expect(secondResults[1]?.content).toMatch(/^OUT_OF_SCOPE/);
  });

  it('sends an invalid submit_report back as an error and accepts the corrected one', async () => {
    const finding = await newFinding({ checkName: 'COLLECTION_ALLOCATION_SUM', entityType: 'Collection', entityId: fx.c2 });
    const { client, requests } = scripted([
      message([toolUse('submit_report', { ...VALID_REPORT, rootCause: 'BLAME_THE_INTERN', evidence: [] })], 'tool_use'),
      message([toolUse('submit_report', { ...VALID_REPORT, evidence: [] })], 'tool_use'),
    ]);
    const result = await svc.runForensicForFinding(finding.id, aiDeps(client));
    expect(result.aiStatus).toBe('COMPLETED');
    const retry = (requests[1]?.['messages'] as Array<{ content: unknown }>)[2]?.content as Array<{ is_error?: boolean; content: string }>;
    expect(retry[0]).toMatchObject({ is_error: true });
    expect(retry[0]?.content).toMatch(/^INVALID_INPUT: rootCause/);
  });

  it('stops at the step budget and still records the rule hits', async () => {
    const finding = await newFinding({ checkName: 'COLLECTION_ALLOCATION_SUM', entityType: 'Collection', entityId: fx.c2 });
    const loop = () => message([toolUse('get_finding', {})], 'tool_use');
    const { client, requests } = scripted([loop(), loop(), loop()]);
    await svc.runForensicForFinding(finding.id, aiDeps(client, { maxSteps: 2 }));
    expect(requests).toHaveLength(2);
    const row = await h.prisma.forensicReport.findUniqueOrThrow({ where: { findingId: finding.id } });
    expect(row).toMatchObject({ aiStatus: 'BUDGET_EXHAUSTED', narrative: null, steps: 2 });
    expect((row.ruleFlags as { hits: unknown[] }).hits.length).toBeGreaterThan(0);
  });

  it('stops at the token budget', async () => {
    const finding = await newFinding({ checkName: 'COLLECTION_ALLOCATION_SUM', entityType: 'Collection', entityId: fx.c2 });
    const { client, requests } = scripted([
      message([toolUse('get_finding', {})], 'tool_use', { input_tokens: 40_000, output_tokens: 15_000 }),
      message([toolUse('get_finding', {})], 'tool_use'),
    ]);
    await svc.runForensicForFinding(finding.id, aiDeps(client, { maxTokens: 50_000 }));
    expect(requests).toHaveLength(1);
    expect((await h.prisma.forensicReport.findUniqueOrThrow({ where: { findingId: finding.id } })).aiStatus).toBe('BUDGET_EXHAUSTED');
  });

  it('records NO_REPORT when the model stops without submitting', async () => {
    const finding = await newFinding({ checkName: 'COLLECTION_ALLOCATION_SUM', entityType: 'Collection', entityId: fx.c2 });
    const { client } = scripted([message([{ type: 'text', text: 'Bence sorun yok.' }], 'end_turn')]);
    expect((await svc.runForensicForFinding(finding.id, aiDeps(client))).aiStatus).toBe('NO_REPORT');
  });

  it('records a refusal as FAILED without retrying', async () => {
    const finding = await newFinding({ checkName: 'COLLECTION_ALLOCATION_SUM', entityType: 'Collection', entityId: fx.c2 });
    const { client } = scripted([message([], 'refusal')]);
    expect((await svc.runForensicForFinding(finding.id, aiDeps(client, { isFinalAttempt: false }))).aiStatus).toBe('FAILED');
  });

  it('throws on a transient provider error so BullMQ retries — and records FAILED only on the last attempt', async () => {
    const { default: AnthropicSdk } = await import('@anthropic-ai/sdk');
    const finding = await newFinding({ checkName: 'COLLECTION_ALLOCATION_SUM', entityType: 'Collection', entityId: fx.c2 });
    const transient = () => new AnthropicSdk.APIConnectionError({ message: 'connection reset' });

    const early = scripted([transient()]);
    await expect(svc.runForensicForFinding(finding.id, aiDeps(early.client, { isFinalAttempt: false }))).rejects.toBeInstanceOf(svc.ForensicRetryableError);
    expect(await h.prisma.forensicReport.count({ where: { findingId: finding.id } })).toBe(0);

    const last = scripted([transient()]);
    const result = await svc.runForensicForFinding(finding.id, aiDeps(last.client, { isFinalAttempt: true }));
    expect(result.aiStatus).toBe('FAILED');
  });

  it('skips the AI step for INSTALLMENT_STATUS findings', async () => {
    const finding = await newFinding({ checkName: 'INSTALLMENT_STATUS', entityType: 'Installment', entityId: fx.installmentId, expected: 'PARTIAL', actual: 'PENDING' });
    const { client, requests } = scripted([]);
    expect((await svc.runForensicForFinding(finding.id, aiDeps(client))).aiStatus).toBe('SKIPPED');
    expect(requests).toHaveLength(0);
  });
});

describe('enqueue hook and read endpoint', () => {
  it('queues findings without a report, never one that has one', async () => {
    const waiting = await newFinding({ checkName: 'COLLECTION_ALLOCATION_SUM', entityType: 'Collection', entityId: fx.c4 });
    const done = await newFinding({ checkName: 'COLLECTION_ALLOCATION_SUM', entityType: 'Collection', entityId: fx.c4 });
    await svc.runForensicForFinding(done.id, NO_AI);
    const queued: string[] = [];
    await svc.enqueueForensicForOpenFindings(async (id) => {
      queued.push(id);
    });
    expect(queued).toContain(waiting.id);
    expect(queued).not.toContain(done.id);
    await svc.runForensicForFinding(waiting.id, NO_AI); // leave nothing waiting behind
  });

  it('serves the report to the GENERAL_MANAGER, and to nobody below', async () => {
    const finding = await newFinding({ checkName: 'COLLECTION_ALLOCATION_SUM', entityType: 'Collection', entityId: fx.c2 });
    await svc.runForensicForFinding(finding.id, NO_AI);
    const path = `/reconciliation/findings/${finding.id}/forensic-report`;

    const ok = await h.call(h.gm, 'GET', path);
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({
      finding: { findingId: finding.id, checkName: 'COLLECTION_ALLOCATION_SUM', scope: { customerId: fx.customerId } },
      report: { aiStatus: 'DISABLED', rulesVersion: 'forensic-rules/v1', narrative: null, evidence: [] },
    });
    expectNoPlantedData(ok.body);

    expect((await h.call(h.agent, 'GET', path)).status).toBe(403);
    expect((await h.call(h.manager, 'GET', path)).status).toBe(403);
    // Not Muhasebe (§34 "Finansal raporlar" are the §29 reports) — route and service.
    expect((await h.call(h.accounting, 'GET', path)).status).toBe(403);
    await expect(svc.getForensicReport({ userId: h.accounting.id, role: 'ACCOUNTING', branchId: null, sessionId: '' }, finding.id)).rejects.toMatchObject({
      name: 'ForbiddenError',
      code: 'ROLE_NOT_ELIGIBLE',
    });
    const missing = await h.call(h.gm, 'GET', `/reconciliation/findings/${randomUUID()}/forensic-report`);
    expect(missing.status).toBe(404);
    expect((await h.call(h.gm, 'GET', '/reconciliation/findings/not-a-uuid/forensic-report')).status).toBe(400);
  });
});
