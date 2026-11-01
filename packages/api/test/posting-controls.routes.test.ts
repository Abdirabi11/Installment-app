import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createActiveFile, day, expectBooksBalance, post, readInstallments, setupHarness, type Harness } from './support/moneyHarness.js';

// Collection posting controls (domain collection/controls.ts) through the
// real route. Defaults (env.ts): backdating window 3 days, ceiling
// 1.000.000 ₺ per collection, agents may bank at most 10.000 ₺ of overpayment
// and never flag one for refund. "Today" is the İstanbul date, so the
// fixtures keep a day of margin either side of the UTC dates they build.
let h: Harness;

beforeAll(async () => {
  h = await setupHarness('CTRL');
}, 60_000);

beforeEach(async () => {
  await h.freshCustomer();
});

afterAll(async () => {
  await h.close();
}, 60_000);

// Two installments of 600,00: #1 due 20 days ago (overdue), #2 in 10 days.
// Activation moved 60 days back, as if the file had been opened then.
const overdueFile = async () => {
  const file = await createActiveFile(h, '120000', {
    planType: 'CUSTOM',
    count: 2,
    intervalType: 'MONTHLY',
    firstDueDate: day(-20),
    customLines: [
      { dueDate: day(-20), amount: '60000' },
      { dueDate: day(10), amount: '60000' },
    ],
  });
  await h.prisma.installmentPlan.update({ where: { id: file.planId }, data: { activatedAt: new Date(Date.now() - 60 * 86_400_000) } });
  return file;
};

const REASON = 'Şubede unutulan makbuz, müşteri dekontu ile doğrulandı';

describe('payment date', () => {
  it('refuses a future date for everyone', async () => {
    const file = await overdueFile();
    for (const actor of [h.agent, h.manager]) {
      for (const paidAt of [day(2), { year: 2099, month: 1, day: 1 }]) {
        const res = await post(h, actor, file.fileId, { amount: '10000', paidAt, backdateReason: REASON });
        expect(res.body.error?.code).toBe('PAID_AT_IN_FUTURE');
      }
    }
  });

  it('an agent cannot rewrite history: backdating the overdue installment to "early" is refused and nothing changes', async () => {
    const file = await overdueFile();
    const res = await post(h, h.agent, file.fileId, { amount: '60000', paidAt: day(-25), backdateReason: REASON });
    expect(res.status).toBe(422);
    expect(res.body.error?.code).toBe('BACKDATE_REQUIRES_SUPERVISOR');
    expect((await readInstallments(h, file.planId))[0]).toMatchObject({ paidAmount: '0', status: 'OVERDUE' });
  });

  it('inside the window an agent posts normally', async () => {
    const file = await overdueFile();
    expect((await post(h, h.agent, file.fileId, { amount: '10000', paidAt: day(-2) })).status).toBe(201);
  });

  it('a manager may backdate beyond the window only with a reason, and the audit row keeps both', async () => {
    const file = await overdueFile();
    const noReason = await post(h, h.manager, file.fileId, { amount: '60000', paidAt: day(-10) });
    expect(noReason.body.error?.code).toBe('BACKDATE_REASON_REQUIRED');

    const ok = await post(h, h.manager, file.fileId, { amount: '60000', paidAt: day(-10), backdateReason: REASON });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    const audit = await h.prisma.auditLog.findFirstOrThrow({ where: { action: 'collection.post', entityId: ok.body['id'] as string } });
    expect(audit.newValue).toMatchObject({ backdateReason: REASON });
    expect((audit.newValue as { backdatedDays: number }).backdatedDays).toBeGreaterThanOrEqual(9);
    await expectBooksBalance(h);
  });

  it('nobody can date a payment before the file existed', async () => {
    const file = await overdueFile();
    const res = await post(h, h.manager, file.fileId, { amount: '10000', paidAt: day(-90), backdateReason: REASON });
    expect(res.body.error?.code).toBe('PAID_AT_BEFORE_FILE');
  });

  it('a correction may keep the original (old) date — its correction reason covers the backdating', async () => {
    const file = await overdueFile();
    const original = await post(h, h.manager, file.fileId, { amount: '30000', paidAt: day(-10), backdateReason: REASON });
    expect(original.status).toBe(201);
    const corrected = await h.call(h.accounting, 'POST', `/files/${file.fileId}/collections/${original.body['id'] as string}/correct`, {
      amount: '35000',
      paidAt: day(-10),
      method: 'CASH',
      mode: { kind: 'AUTO' },
      reason: 'Tutar yanlış girilmişti, makbuzdaki tutarla düzeltildi',
    });
    expect(corrected.status, JSON.stringify(corrected.body)).toBe(201);
    await expectBooksBalance(h);
  });
});

describe('amounts', () => {
  it('a number too large for the database is a validation error, never a 500', async () => {
    const file = await overdueFile();
    const res = await post(h, h.manager, file.fileId, { amount: '99999999999999999999', remainderDisposition: { kind: 'ADVANCE' } });
    expect(res.status).toBe(400);
    expect(res.body.error?.code).toBe('VALIDATION_ERROR');
  });

  it('no single collection above the ceiling, whoever posts it', async () => {
    const file = await overdueFile();
    for (const actor of [h.agent, h.manager]) {
      const res = await post(h, actor, file.fileId, { amount: '100000001', remainderDisposition: { kind: 'ADVANCE' } });
      expect(res.body.error?.code).toBe('COLLECTION_AMOUNT_OVER_LIMIT');
    }
  });

  it('an agent may bank a small overpayment but not a large one; a manager may', async () => {
    const file = await overdueFile(); // 1.200,00 open
    const small = await post(h, h.agent, file.fileId, { amount: '130000', remainderDisposition: { kind: 'ADVANCE' } }); // 100,00 over
    expect(small.status, JSON.stringify(small.body)).toBe(201);

    const second = await overdueFile();
    const large = await post(h, h.agent, second.fileId, { amount: '5120000', remainderDisposition: { kind: 'ADVANCE' } }); // 50.000,00 over
    expect(large.body.error?.code).toBe('OVERPAYMENT_REQUIRES_SUPERVISOR');
    expect((await post(h, h.manager, second.fileId, { amount: '5120000', remainderDisposition: { kind: 'ADVANCE' } })).status).toBe(201);
    await expectBooksBalance(h);
  });

  it('a receivable file is money still owed: no 0 ₺ file, no down payment covering the whole total', async () => {
    const open = (totalAmount: string, downPayment?: string) =>
      h.call(h.agent, 'POST', '/files', {
        customerId: h.customer.id,
        branchId: h.branch.id,
        type: 'TEDAVI',
        currency: 'TRY',
        totalAmount,
        ...(downPayment ? { downPayment } : {}),
      });
    expect((await open('0')).status).toBe(400);
    expect((await open('90000', '90000')).status).toBe(400);
    expect((await open('90000', '90001')).status).toBe(400);
    expect((await open('90000', '89999')).status).toBe(201);
  });

  it('the audit’s 50M ₺ fabricated-refund probe is now refused at every step for an agent', async () => {
    const file = await overdueFile();
    const res = await post(h, h.agent, file.fileId, { amount: '5000000000', remainderDisposition: { kind: 'REFUND' } });
    expect(res.status).toBe(422);
    expect(await h.prisma.customerAdvance.count({ where: { customerId: h.customer.id } })).toBe(0);
  });
});
