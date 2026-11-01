import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  createActiveFile,
  day,
  expectBooksBalance,
  post,
  readInstallments,
  setupHarness,
  type ActiveFile,
  type Harness,
} from './support/moneyHarness.js';

// §8.1 Devreden Bakiye through the real routes: an underpaid installment's
// remainder is carried to the next open installment and falls due on its
// date. The ledger never moves — amounts, allocations and contractual due
// dates stay as posted — only the derived caches (status, carriedDueDate)
// follow, and the §12.3 oracle (expectBooksBalance) recomputes both.
let h: Harness;

beforeAll(async () => {
  h = await setupHarness('CARRY');
}, 60_000);

beforeEach(async () => {
  await h.resetRateLimits();
  await h.freshCustomer();
});

afterAll(async () => {
  await h.close();
}, 60_000);

const iso = (offset: number): string => {
  const d = day(offset);
  return new Date(Date.UTC(d.year, d.month - 1, d.day)).toISOString();
};

// The client's example: three installments of 20.000 ₺, the first already
// past its date.
const threeOf20k = (): Promise<ActiveFile> =>
  createActiveFile(h, '6000000', {
    planType: 'CUSTOM',
    count: 3,
    intervalType: 'MONTHLY',
    firstDueDate: day(-10),
    customLines: [
      { dueDate: day(-10), amount: '2000000' },
      { dueDate: day(20), amount: '2000000' },
      { dueDate: day(50), amount: '2000000' },
    ],
  });

const carriedDueDate = async (installmentId: string): Promise<string | null> =>
  (await h.prisma.installment.findUniqueOrThrow({ where: { id: installmentId } })).carriedDueDate?.toISOString() ?? null;

const activePlan = async (fileId: string) => {
  const res = await h.call(h.agent, 'GET', `/files/${fileId}/plans/active`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body['installments'] as Array<{ seq: number; amount: string; carriedOut: string; carriedIn: string; carriedToSeq: number | null; carriedDueDate: string | null }>;
};

describe('Devreden Bakiye — underpayment carries forward', () => {
  it('18.000 paid on a 20.000 installment: 2.000 moves to #2 (22.000), and #1 is no longer overdue', async () => {
    const file = await threeOf20k();
    const [i1, i2, i3] = file.installments;
    expect((await post(h, h.agent, file.fileId, { amount: '1800000' })).status).toBe(201);

    const rows = await readInstallments(h, file.planId);
    // Nothing in the ledger moved: amounts as contracted, the payment on #1.
    expect(rows.map((r) => [r.seq, r.amount, r.paidAmount])).toEqual([
      [1, '2000000', '1800000'],
      [2, '2000000', '0'],
      [3, '2000000', '0'],
    ]);
    // #1 is past its own date but its remainder is now owed on #2's date.
    expect(rows[0]?.status).toBe('PARTIAL');
    expect(rows[0]?.dueDate).toBe(iso(-10)); // contractual date unchanged
    expect(await carriedDueDate(i1!.id)).toBe(iso(20));
    expect(await carriedDueDate(i2!.id)).toBeNull();
    expect(await carriedDueDate(i3!.id)).toBeNull();

    const plan = await activePlan(file.fileId);
    expect(plan[0]).toMatchObject({ carriedOut: '200000', carriedToSeq: 2, carriedDueDate: iso(20), carriedIn: '0' });
    expect(plan[1]).toMatchObject({ amount: '2000000', carriedIn: '200000', carriedOut: '0', carriedToSeq: null });
    expect(plan[2]).toMatchObject({ carriedIn: '0', carriedOut: '0' });

    // Not on the overdue lists.
    const overdue = await h.call(h.agent, 'GET', `/files?health=OVERDUE&pageSize=100`);
    expect((overdue.body['items'] as { id: string }[]).map((f) => f.id)).not.toContain(file.fileId);

    await expectBooksBalance(h);
  });

  it('the next 22.000 closes both (AUTO pays the carried 2.000 first), and nothing stays carried', async () => {
    const file = await threeOf20k();
    expect((await post(h, h.agent, file.fileId, { amount: '1800000' })).status).toBe(201);
    expect((await post(h, h.agent, file.fileId, { amount: '2200000' })).status).toBe(201);

    const rows = await readInstallments(h, file.planId);
    expect(rows.map((r) => [r.seq, r.paidAmount, r.status])).toEqual([
      [1, '2000000', 'PAID'],
      [2, '2000000', 'PAID_EARLY'],
      [3, '0', 'PENDING'],
    ]);
    for (const r of rows) expect(await carriedDueDate(r.id)).toBeNull();
    await expectBooksBalance(h);
  });

  it('paying 21.000 next leaves #2 1.000 short, which carries on to #3', async () => {
    const file = await threeOf20k();
    expect((await post(h, h.agent, file.fileId, { amount: '1800000' })).status).toBe(201);
    expect((await post(h, h.agent, file.fileId, { amount: '2100000' })).status).toBe(201);

    const [i1, i2] = file.installments;
    expect(await carriedDueDate(i1!.id)).toBeNull();
    expect(await carriedDueDate(i2!.id)).toBe(iso(50));
    const plan = await activePlan(file.fileId);
    expect(plan[1]).toMatchObject({ carriedOut: '100000', carriedToSeq: 3 });
    expect(plan[2]).toMatchObject({ carriedIn: '100000' });
    await expectBooksBalance(h);
  });

  it('cancelling the payment that closed the carry brings the carry back — derived, never stored as money', async () => {
    const file = await threeOf20k();
    expect((await post(h, h.agent, file.fileId, { amount: '1800000' })).status).toBe(201);
    const second = await post(h, h.agent, file.fileId, { amount: '2200000' });
    expect(second.status).toBe(201);

    const cancelled = await h.call(h.accounting, 'POST', `/collections/${second.body['id'] as string}/cancel`, { reason: 'yanlış müşteriye girildi' });
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);

    const [i1] = file.installments;
    const rows = await readInstallments(h, file.planId);
    expect(rows.map((r) => [r.seq, r.paidAmount, r.status])).toEqual([
      [1, '1800000', 'PARTIAL'],
      [2, '0', 'PENDING'],
      [3, '0', 'PENDING'],
    ]);
    expect(await carriedDueDate(i1!.id)).toBe(iso(20));
    await expectBooksBalance(h);
  });
});

describe('Devreden Bakiye — what does not carry', () => {
  it('an untouched overdue installment stays OVERDUE', async () => {
    const file = await threeOf20k();
    const [i1] = file.installments;
    const rows = await readInstallments(h, file.planId);
    expect(rows[0]?.status).toBe('OVERDUE');
    expect(await carriedDueDate(i1!.id)).toBeNull();
  });

  it('the last installment owed keeps its own date and is overdue when underpaid', async () => {
    const file = await createActiveFile(h, '2000000', {
      planType: 'CUSTOM',
      count: 1,
      intervalType: 'MONTHLY',
      firstDueDate: day(-5),
      customLines: [{ dueDate: day(-5), amount: '2000000' }],
    });
    expect((await post(h, h.agent, file.fileId, { amount: '1800000' })).status).toBe(201);
    const [only] = await readInstallments(h, file.planId);
    expect(only?.status).toBe('PARTIAL_OVERDUE');
    expect(await carriedDueDate(only!.id)).toBeNull();
    await expectBooksBalance(h);
  });

  it('the nightly oracle repairs a stale carriedDueDate and records it', async () => {
    const file = await threeOf20k();
    expect((await post(h, h.agent, file.fileId, { amount: '1800000' })).status).toBe(201);
    const [i1] = file.installments;
    // Simulate a lost cache write: no carry, status as before the rule.
    await h.prisma.installment.update({ where: { id: i1!.id }, data: { carriedDueDate: null, status: 'PARTIAL_OVERDUE' } });

    const { checkInstallmentStatus } = await import('../src/services/reconciliation.service.js');
    const { istanbulDate } = await import('../src/services/localDate.util.js');
    expect(await checkInstallmentStatus(istanbulDate(new Date()))).toBeGreaterThanOrEqual(1);

    const repaired = await h.prisma.installment.findUniqueOrThrow({ where: { id: i1!.id } });
    expect(repaired.status).toBe('PARTIAL');
    expect(repaired.carriedDueDate?.toISOString()).toBe(iso(20));
    const finding = await h.prisma.reconciliationFinding.findFirst({ where: { entityId: i1!.id, checkName: 'INSTALLMENT_STATUS' } });
    expect(finding?.expected).toBe(`PARTIAL carriedDueDate=${iso(20).slice(0, 10)}`);
    await h.prisma.reconciliationFinding.deleteMany({ where: { entityId: i1!.id } });
  });
});
