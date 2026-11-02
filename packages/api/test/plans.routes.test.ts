import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  createActiveFile,
  createDraftFile,
  day,
  expectBooksBalance,
  readInstallments,
  readLedger,
  setupHarness,
  type Harness,
} from './support/moneyHarness.js';

// Sprint 3 — plans & activation, through the real routes. Amounts are minor
// units (kuruş) as strings, as on the wire. Due dates for schedule shape are
// fixed in 2030 so the assertions don't depend on the day the suite runs.

let h: Harness;

beforeAll(async () => {
  h = await setupHarness('PLAN');
}, 60_000);

beforeEach(async () => {
  await h.resetRateLimits();
  await h.freshCustomer();
});

afterAll(async () => {
  await h.close();
}, 60_000);

const d = (year: number, month: number, dayOfMonth: number) => ({ year, month, day: dayOfMonth });
const createPlan = (fileId: string, body: Record<string, unknown>, actor: Harness['agent'] = h.agent) =>
  h.call(actor, 'POST', `/files/${fileId}/plans`, body);
const activate = (fileId: string, planId: string, body: Record<string, unknown> = {}, key?: string, actor: Harness['agent'] = h.agent) =>
  h.call(actor, 'POST', `/files/${fileId}/plans/${planId}/activate`, body, key);

describe('schedule generation', () => {
  it('EQUAL: floor split with the remainder on the first line (§7.1), monthly steps', async () => {
    const fileId = await createDraftFile(h, '100000');
    const res = await createPlan(fileId, { planType: 'EQUAL', count: 3, intervalType: 'MONTHLY', firstDueDate: d(2030, 1, 15) });

    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ status: 'DRAFT', version: 1, planType: 'EQUAL', installmentCount: 3 });
    const rows = await readInstallments(h, res.body['id'] as string);
    expect(rows.map((r) => r.amount)).toEqual(['33334', '33333', '33333']);
    expect(rows.map((r) => r.dueDate.slice(0, 10))).toEqual(['2030-01-15', '2030-02-15', '2030-03-15']);
    expect(rows.every((r) => r.paidAmount === '0' && r.status === 'PENDING')).toBe(true);
    expect(await h.prisma.auditLog.count({ where: { action: 'plan.create', entityId: res.body['id'] as string } })).toBe(1);
  });

  it('EQUAL: a month-end anchor falls back to the last day of shorter months (§8)', async () => {
    const fileId = await createDraftFile(h, '90000');
    const res = await createPlan(fileId, { planType: 'EQUAL', count: 3, intervalType: 'MONTHLY', firstDueDate: d(2030, 1, 31) });
    expect(res.status).toBe(201);
    const rows = await readInstallments(h, res.body['id'] as string);
    expect(rows.map((r) => r.dueDate.slice(0, 10))).toEqual(['2030-01-31', '2030-02-28', '2030-03-31']);
  });

  it('EQUAL: the schedule covers total minus down payment', async () => {
    const fileId = await createDraftFile(h, '100000', '10000');
    const res = await createPlan(fileId, { planType: 'EQUAL', count: 4, intervalType: 'MONTHLY', firstDueDate: d(2030, 1, 10) });
    const rows = await readInstallments(h, res.body['id'] as string);
    expect(rows.map((r) => r.amount)).toEqual(['22500', '22500', '22500', '22500']);
  });

  it('CUSTOM: lines taken verbatim; structural errors refused with nothing written', async () => {
    const fileId = await createDraftFile(h, '100000');
    const ok = await createPlan(fileId, {
      planType: 'CUSTOM',
      count: 2,
      intervalType: 'MONTHLY',
      firstDueDate: d(2030, 2, 10),
      customLines: [
        { dueDate: d(2030, 2, 10), amount: '40000' },
        { dueDate: d(2030, 6, 1), amount: '60000' },
      ],
    });
    expect(ok.status).toBe(201);
    const rows = await readInstallments(h, ok.body['id'] as string);
    expect(rows.map((r) => [r.dueDate.slice(0, 10), r.amount])).toEqual([
      ['2030-02-10', '40000'],
      ['2030-06-01', '60000'],
    ]);

    const before = await h.prisma.installmentPlan.count({ where: { fileId } });
    const refuse = async (body: Record<string, unknown>, code: string) => {
      const res = await createPlan(fileId, { planType: 'CUSTOM', intervalType: 'MONTHLY', firstDueDate: d(2030, 2, 10), ...body });
      expect(res.status, JSON.stringify(res.body)).toBe(422);
      expect(res.body.error?.code).toBe(code);
    };
    await refuse(
      { count: 2, customLines: [{ dueDate: d(2030, 6, 1), amount: '50000' }, { dueDate: d(2030, 2, 10), amount: '50000' }] },
      'CUSTOM_LINES_NOT_ASCENDING',
    );
    await refuse({ count: 3, customLines: [{ dueDate: d(2030, 2, 10), amount: '100000' }] }, 'CUSTOM_LINES_COUNT_MISMATCH');
    await refuse({ count: 1, customLines: [{ dueDate: d(2030, 2, 10), amount: '0' }] }, 'CUSTOM_LINE_NON_POSITIVE_AMOUNT');
    expect(await h.prisma.installmentPlan.count({ where: { fileId } })).toBe(before);
  });

  it('HYBRID: explicit leading lines, then EQUAL over what is left', async () => {
    const fileId = await createDraftFile(h, '100000', '10000');
    const res = await createPlan(fileId, {
      planType: 'HYBRID',
      count: 3,
      intervalType: 'MONTHLY',
      firstDueDate: d(2030, 2, 15),
      customLines: [{ dueDate: d(2030, 1, 15), amount: '30000' }],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const rows = await readInstallments(h, res.body['id'] as string);
    expect(rows.map((r) => [r.seq, r.dueDate.slice(0, 10), r.amount])).toEqual([
      [1, '2030-01-15', '30000'],
      [2, '2030-02-15', '30000'],
      [3, '2030-03-15', '30000'],
    ]);

    const leadingTooMany = await createPlan(fileId, {
      planType: 'HYBRID',
      count: 1,
      intervalType: 'MONTHLY',
      firstDueDate: d(2030, 2, 15),
      customLines: [{ dueDate: d(2030, 1, 15), amount: '30000' }],
    });
    expect(leadingTooMany.body.error?.code).toBe('HYBRID_LEADING_LINES_EXCEED_COUNT');
    const tailTooEarly = await createPlan(fileId, {
      planType: 'HYBRID',
      count: 3,
      intervalType: 'MONTHLY',
      firstDueDate: d(2029, 12, 1),
      customLines: [{ dueDate: d(2030, 1, 15), amount: '30000' }],
    });
    expect(tailTooEarly.body.error?.code).toBe('HYBRID_FIRST_DUE_DATE_BEFORE_LEADING_LINES');
  });

  it('plans can only be added to a DRAFT file, and versions increment', async () => {
    const fileId = await createDraftFile(h, '100000');
    const body = { planType: 'EQUAL', count: 2, intervalType: 'MONTHLY', firstDueDate: d(2030, 1, 10) };
    expect((await createPlan(fileId, body)).body['version']).toBe(1);
    const second = await createPlan(fileId, body);
    expect(second.body['version']).toBe(2);

    expect((await activate(fileId, second.body['id'] as string)).status).toBe(200);
    // Once a plan is active, another one is a replacement (REPLACE_PLAN):
    // branch staff are refused on role; accounting gets past RBAC and meets
    // the domain rule that a plan can only be added to a DRAFT file.
    expect((await createPlan(fileId, body)).body.error?.code).toBe('ROLE_NOT_ELIGIBLE');
    const late = await createPlan(fileId, body, h.accounting);
    expect(late.status).toBe(422);
    expect(late.body.error?.code).toBe('FILE_NOT_DRAFT');
  });
});

describe('activation — the INV-1 gate', () => {
  it('refuses a plan whose installments + down payment ≠ total, and leaves no trace', async () => {
    const fileId = await createDraftFile(h, '100000', '20000');
    // CUSTOM lines are taken verbatim at creation (INV-1 is not checked for
    // a draft), so this mismatched draft reaches the gate: 20000 + 70000 ≠ 100000.
    const draft = await createPlan(fileId, {
      planType: 'CUSTOM',
      count: 2,
      intervalType: 'MONTHLY',
      firstDueDate: d(2030, 1, 10),
      customLines: [
        { dueDate: d(2030, 1, 10), amount: '35000' },
        { dueDate: d(2030, 2, 10), amount: '35000' },
      ],
    });
    expect(draft.status).toBe(201);
    const planId = draft.body['id'] as string;

    const res = await activate(fileId, planId, { downPaymentMethod: 'CASH' });
    expect(res.status).toBe(422);
    expect(res.body.error?.code).toBe('INV1_VIOLATED');

    expect((await h.prisma.installmentPlan.findUniqueOrThrow({ where: { id: planId } })).status).toBe('DRAFT');
    expect((await h.prisma.receivableFile.findUniqueOrThrow({ where: { id: fileId } })).status).toBe('DRAFT');
    expect(await h.prisma.collection.count({ where: { fileId } })).toBe(0);
    expect(await readLedger(h, { fileId })).toEqual([]);
    expect(await h.prisma.auditLog.count({ where: { action: 'plan.activate', entityId: planId } })).toBe(0);
  });

  it('a matching CUSTOM plan passes the same gate', async () => {
    const fileId = await createDraftFile(h, '100000', '20000');
    const draft = await createPlan(fileId, {
      planType: 'CUSTOM',
      count: 2,
      intervalType: 'MONTHLY',
      firstDueDate: d(2030, 1, 10),
      customLines: [
        { dueDate: d(2030, 1, 10), amount: '30000' },
        { dueDate: d(2030, 2, 10), amount: '50000' },
      ],
    });
    const res = await activate(fileId, draft.body['id'] as string, { downPaymentMethod: 'CASH' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body['status']).toBe('ACTIVE');
    await expectBooksBalance(h);
  });
});

describe('activation — down payment and bookkeeping', () => {
  it('a down payment needs a payment method; without one nothing is activated', async () => {
    const fileId = await createDraftFile(h, '100000', '20000');
    const draft = await createPlan(fileId, { planType: 'EQUAL', count: 2, intervalType: 'MONTHLY', firstDueDate: d(2030, 1, 10) });
    const res = await activate(fileId, draft.body['id'] as string, {});
    expect(res.status).toBe(422);
    expect(res.body.error?.code).toBe('DOWN_PAYMENT_METHOD_REQUIRED');
    expect((await h.prisma.installmentPlan.findUniqueOrThrow({ where: { id: draft.body['id'] as string } })).status).toBe('DRAFT');
    expect(await h.prisma.collection.count({ where: { fileId } })).toBe(0);
  });

  it('activation with a down payment: file & plan ACTIVE, one down-payment collection, one ledger credit, no allocations; audited; books balance', async () => {
    const file = await createActiveFile(
      h,
      '100000',
      { planType: 'EQUAL', count: 2, intervalType: 'MONTHLY', firstDueDate: day(30) },
      '20000',
    );

    expect((await h.prisma.receivableFile.findUniqueOrThrow({ where: { id: file.fileId } })).status).toBe('ACTIVE');
    expect((await h.prisma.installmentPlan.findUniqueOrThrow({ where: { id: file.planId } })).status).toBe('ACTIVE');

    const collections = await h.prisma.collection.findMany({ where: { fileId: file.fileId } });
    expect(collections).toHaveLength(1);
    const dp = collections[0];
    expect(dp?.isDownPayment).toBe(true);
    expect(dp?.amount.toString()).toBe('200');
    expect(dp?.method).toBe('CASH');
    expect(dp?.receiptNo).toBeTruthy();
    expect(await h.prisma.collectionAllocation.count({ where: { collectionId: dp?.id ?? '' } })).toBe(0);

    // The debt first (the whole totalAmount), then the down payment's credit.
    const ledger = await readLedger(h, { fileId: file.fileId });
    expect(ledger).toEqual([
      expect.objectContaining({ entryType: 'DEBT', debit: '100000', credit: '0', sourceType: 'ReceivableFile', sourceId: file.fileId }),
      expect.objectContaining({ entryType: 'COLLECTION', credit: '20000', debit: '0', sourceType: 'Collection', sourceId: dp?.id }),
    ]);

    const installments = await readInstallments(h, file.planId);
    expect(installments.map((i) => [i.amount, i.paidAmount, i.status])).toEqual([
      ['40000', '0', 'PENDING'],
      ['40000', '0', 'PENDING'],
    ]);

    expect(await h.prisma.auditLog.count({ where: { action: 'plan.activate', entityId: file.planId } })).toBe(1);
    expect(await h.prisma.domainEventLog.count({ where: { eventType: 'PlanActivated', aggregateId: file.planId } })).toBe(1);
    await expectBooksBalance(h);
  });

  it('activation without a down payment writes no collection — only the DEBT line for the whole file', async () => {
    const file = await createActiveFile(h, '60000', { planType: 'EQUAL', count: 3, intervalType: 'MONTHLY', firstDueDate: day(30) });
    expect(await h.prisma.collection.count({ where: { fileId: file.fileId } })).toBe(0);
    expect(await readLedger(h, { fileId: file.fileId })).toEqual([
      expect.objectContaining({ entryType: 'DEBT', debit: '60000', credit: '0', sourceType: 'ReceivableFile', sourceId: file.fileId }),
    ]);
    await expectBooksBalance(h);
  });
});

describe('activation — installment statuses are correct from the start', () => {
  it('a line due today is DUE_TODAY and a backdated line is OVERDUE immediately — not only after the nightly sweep', async () => {
    const file = await createActiveFile(h, '90000', {
      planType: 'CUSTOM',
      count: 3,
      intervalType: 'MONTHLY',
      firstDueDate: day(-10),
      customLines: [
        { dueDate: day(-10), amount: '30000' },
        { dueDate: day(0), amount: '30000' },
        { dueDate: day(30), amount: '30000' },
      ],
    });
    expect(file.installments.map((i) => i.status)).toEqual(['OVERDUE', 'DUE_TODAY', 'PENDING']);
    expect((await readInstallments(h, file.planId)).map((i) => i.status)).toEqual(['OVERDUE', 'DUE_TODAY', 'PENDING']);
    await expectBooksBalance(h);
  });
});

describe('activation — only once', () => {
  it('re-activating the active plan, or activating a second draft, is refused and changes nothing (INV-5)', async () => {
    const fileId = await createDraftFile(h, '100000', '10000');
    const body = { planType: 'EQUAL', count: 2, intervalType: 'MONTHLY', firstDueDate: day(30) };
    const first = (await createPlan(fileId, body)).body['id'] as string;
    const second = (await createPlan(fileId, body)).body['id'] as string;

    expect((await activate(fileId, first, { downPaymentMethod: 'CASH' })).status).toBe(200);

    // Branch staff: refused on role (REPLACE_PLAN); accounting: past RBAC,
    // refused by the domain (INV-5).
    expect((await activate(fileId, first, { downPaymentMethod: 'CASH' })).body.error?.code).toBe('ROLE_NOT_ELIGIBLE');
    expect((await activate(fileId, second, { downPaymentMethod: 'CASH' })).body.error?.code).toBe('ROLE_NOT_ELIGIBLE');
    const again = await activate(fileId, first, { downPaymentMethod: 'CASH' }, undefined, h.accounting);
    expect(again.status).toBe(422);
    const other = await activate(fileId, second, { downPaymentMethod: 'CASH' }, undefined, h.accounting);
    expect(other.status).toBe(422);

    expect((await h.prisma.installmentPlan.findUniqueOrThrow({ where: { id: second } })).status).toBe('DRAFT');
    expect(await h.prisma.installmentPlan.count({ where: { fileId, status: 'ACTIVE' } })).toBe(1);
    expect(await h.prisma.collection.count({ where: { fileId, isDownPayment: true } })).toBe(1);
    await expectBooksBalance(h);
  });

  it('two simultaneous activations (different keys) → exactly one succeeds and one down payment exists', async () => {
    const fileId = await createDraftFile(h, '100000', '10000');
    const planId = (await createPlan(fileId, { planType: 'EQUAL', count: 2, intervalType: 'MONTHLY', firstDueDate: day(30) })).body[
      'id'
    ] as string;

    // The GM on both sides (it may activate a first plan AND replace one),
    // so the loser meets the domain rule (422); an agent's losing request
    // would be refused on role instead (403).
    const results = await Promise.all([
      activate(fileId, planId, { downPaymentMethod: 'CASH' }, undefined, h.gm),
      activate(fileId, planId, { downPaymentMethod: 'CASH' }, undefined, h.gm),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 422]);
    expect(await h.prisma.collection.count({ where: { fileId, isDownPayment: true } })).toBe(1);
    // One activation's bookkeeping, not two: one DEBT, one down-payment credit.
    expect((await readLedger(h, { fileId })).map((e) => e.entryType)).toEqual(['DEBT', 'COLLECTION']);
    expect(await h.prisma.auditLog.count({ where: { action: 'plan.activate', entityId: planId } })).toBe(1);
    await expectBooksBalance(h);
  });

  it('a retried activation (same key) replays the original response instead of running again', async () => {
    const fileId = await createDraftFile(h, '100000', '10000');
    const planId = (await createPlan(fileId, { planType: 'EQUAL', count: 2, intervalType: 'MONTHLY', firstDueDate: day(30) })).body[
      'id'
    ] as string;
    const key = `${h.tag}-activate-${randomUUID()}`;

    const first = await activate(fileId, planId, { downPaymentMethod: 'CASH' }, key);
    const retry = await activate(fileId, planId, { downPaymentMethod: 'CASH' }, key);
    expect(first.status).toBe(200);
    expect(retry.status).toBe(200);
    expect(retry.body).toEqual(first.body);
    expect(await h.prisma.collection.count({ where: { fileId, isDownPayment: true } })).toBe(1);
  });

  it('GET active plan: 404 before activation, the plan with its installments after', async () => {
    const fileId = await createDraftFile(h, '50000');
    expect((await h.call(h.agent, 'GET', `/files/${fileId}/plans/active`)).status).toBe(404);
    const planId = (await createPlan(fileId, { planType: 'EQUAL', count: 2, intervalType: 'MONTHLY', firstDueDate: day(30) })).body[
      'id'
    ] as string;
    await activate(fileId, planId);
    const res = await h.call(h.agent, 'GET', `/files/${fileId}/plans/active`);
    expect(res.status).toBe(200);
    expect(res.body['id']).toBe(planId);
    expect((res.body['installments'] as unknown[]).length).toBe(2);
  });
});
