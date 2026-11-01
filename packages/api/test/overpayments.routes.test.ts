import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  createActiveFile,
  day,
  expectBooksBalance,
  post,
  readAdvances,
  readAllocations,
  readInstallments,
  readLedger,
  cashMovements,
  setupHarness,
  type ActiveFile,
  type Harness,
} from './support/moneyHarness.js';

// Sprint 5 — allocation modes (§9: TARGETED, MANUAL), overpayment
// dispositions (INV-7: ADVANCE / REFUND / OFFSET), refunds and applying an
// advance, through the real routes.
//
// Ledger conventions under test (ARCHITECTURE.md §5, §9): cash is booked
// once — COLLECTION for what settled the file, ADVANCE_IN for a banked
// remainder; applying an advance is a balanced ADVANCE_APPLIED pair; refunds
// are customer-level; cancelling an overpaid payment voids its untouched
// advance and is refused once any of it was used. The tests marked D1–D6
// were written against the previous model and failed for exactly those
// defects before the fix; they now pass.

let h: Harness;

beforeAll(async () => {
  h = await setupHarness('OVER');
}, 60_000);

beforeEach(async () => {
  await h.resetRateLimits();
  await h.freshCustomer();
});

afterAll(async () => {
  await h.close();
}, 60_000);

// 300.00 overdue, 300.00 due in 20 days, 400.00 due in 50 days — total 1000.00.
const standardFile = (): Promise<ActiveFile> =>
  createActiveFile(h, '100000', {
    planType: 'CUSTOM',
    count: 3,
    intervalType: 'MONTHLY',
    firstDueDate: day(-10),
    customLines: [
      { dueDate: day(-10), amount: '30000' },
      { dueDate: day(20), amount: '30000' },
      { dueDate: day(50), amount: '40000' },
    ],
  });

const nothingWritten = async (fileId: string): Promise<void> => {
  expect(await h.prisma.collection.count({ where: { fileId } })).toBe(0);
  // Only what activation booked (the DEBT line) — the refused posting added nothing.
  expect((await readLedger(h, { fileId })).map((e) => e.entryType)).toEqual(['DEBT']);
};

describe('TARGETED allocation', () => {
  it('skipping an older overdue installment needs explicit acknowledgement; without it nothing is written', async () => {
    const file = await standardFile();
    const target = file.installments[1]?.id;

    const refused = await post(h, h.agent, file.fileId, { amount: '30000', mode: { kind: 'TARGETED', installmentId: target } });
    expect(refused.status).toBe(422);
    expect(refused.body.error?.code).toBe('OLDER_OVERDUE_REQUIRES_ACKNOWLEDGEMENT');
    await nothingWritten(file.fileId);

    const ok = await post(h, h.agent, file.fileId, {
      amount: '30000',
      mode: { kind: 'TARGETED', installmentId: target },
      targetedAcknowledged: true,
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect(ok.body['warnings']).toEqual([expect.objectContaining({ code: 'WARN_OLDER_OVERDUE_EXISTS' })]);
    expect(await readAllocations(h, ok.body['id'] as string)).toEqual([{ installmentId: target, amount: '30000', isReversal: false }]);
    expect((await readInstallments(h, file.planId)).map((i) => [i.paidAmount, i.status])).toEqual([
      ['0', 'OVERDUE'],
      ['30000', 'PAID_EARLY'],
      ['0', 'PENDING'],
    ]);
    await expectBooksBalance(h);
  });

  it('an amount above the target’s remaining spills over, oldest first', async () => {
    const file = await standardFile();
    const res = await post(h, h.agent, file.fileId, {
      amount: '50000',
      mode: { kind: 'TARGETED', installmentId: file.installments[2]?.id },
      targetedAcknowledged: true,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(await readAllocations(h, res.body['id'] as string)).toEqual([
      { installmentId: file.installments[2]?.id, amount: '40000', isReversal: false },
      { installmentId: file.installments[0]?.id, amount: '10000', isReversal: false },
    ]);
    // #1's 200.00 shortfall is carried to #2, the next untouched installment
    // (§8.1 Devreden Bakiye): owed in 20 days, so not overdue.
    expect((await readInstallments(h, file.planId)).map((i) => [i.paidAmount, i.status])).toEqual([
      ['10000', 'PARTIAL'],
      ['0', 'PENDING'],
      ['40000', 'PAID_EARLY'],
    ]);
    await expectBooksBalance(h);
  });
});

describe('MANUAL allocation', () => {
  it('refuses splits that do not add up, exceed what is owed, repeat, or name another file’s installment — writing nothing', async () => {
    const file = await standardFile();
    const other = await standardFile();
    const [i1, , i3] = file.installments;
    const manual = (amount: string, splits: Array<{ installmentId: string | undefined; amount: string }>) =>
      post(h, h.agent, file.fileId, { amount, mode: { kind: 'MANUAL', splits } });

    const cases: Array<[Awaited<ReturnType<typeof manual>>, string]> = [
      [await manual('30000', [{ installmentId: i1?.id, amount: '20000' }]), 'MANUAL_SPLIT_SUM_MISMATCH'],
      [await manual('35000', [{ installmentId: i1?.id, amount: '35000' }]), 'MANUAL_SPLIT_EXCEEDS_REMAINING'],
      [
        await manual('20000', [
          { installmentId: i1?.id, amount: '10000' },
          { installmentId: i1?.id, amount: '10000' },
        ]),
        'MANUAL_SPLIT_DUPLICATE_INSTALLMENT',
      ],
      [await manual('10000', [{ installmentId: other.installments[0]?.id, amount: '10000' }]), 'INSTALLMENT_NOT_FOUND'],
    ];
    for (const [res, code] of cases) {
      expect(res.status, code).toBe(422);
      expect(res.body.error?.code).toBe(code);
    }
    await nothingWritten(file.fileId);

    const ok = await manual('30000', [
      { installmentId: i1?.id, amount: '10000' },
      { installmentId: i3?.id, amount: '20000' },
    ]);
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect(await readAllocations(h, ok.body['id'] as string)).toEqual([
      { installmentId: i3?.id, amount: '20000', isReversal: false },
      { installmentId: i1?.id, amount: '10000', isReversal: false },
    ]);
    // #1's shortfall is carried to #2 (§8.1); #3 is the last owed and keeps its date.
    expect((await readInstallments(h, file.planId)).map((i) => [i.paidAmount, i.status])).toEqual([
      ['10000', 'PARTIAL'],
      ['0', 'PENDING'],
      ['20000', 'PARTIAL'],
    ]);
    await expectBooksBalance(h);
  });
});

describe('overpayment (INV-7)', () => {
  it('without a disposition the whole posting is refused', async () => {
    const file = await standardFile();
    const res = await post(h, h.agent, file.fileId, { amount: '110000' });
    expect(res.status).toBe(422);
    expect(res.body.error?.code).toBe('REMAINDER_DISPOSITION_REQUIRED');
    await nothingWritten(file.fileId);
  });

  // D1 (regression test).
  it('ADVANCE: the file is paid off, the extra becomes a customer advance, and the cash is booked once', async () => {
    const file = await standardFile();
    const res = await post(h, h.agent, file.fileId, { amount: '110000', remainderDisposition: { kind: 'ADVANCE' } });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body['remainder']).toBe('10000');
    const collectionId = res.body['id'] as string;

    const allocated = (await readAllocations(h, collectionId)).reduce((s, a) => s + BigInt(a.amount), 0n);
    expect(allocated).toBe(100000n);
    expect((await readInstallments(h, file.planId)).every((i) => i.paidAmount === i.amount)).toBe(true);
    expect((await h.prisma.receivableFile.findUniqueOrThrow({ where: { id: file.fileId } })).status).toBe('COMPLETED');

    expect(await readAdvances(h)).toEqual([expect.objectContaining({ amount: '10000', usedAmount: '0', sourceCollectionId: collectionId })]);

    // 1100.00 of cash arrived. The ledger must say so exactly once: what
    // settled the file, plus what was banked as an advance — not the full
    // amount *and* the advance on top.
    const ledger = cashMovements(await readLedger(h, { customerId: h.customer.id, fileId: file.fileId }));
    const credited = ledger.reduce((s, e) => s + BigInt(e.credit) - BigInt(e.debit), 0n);
    expect(credited).toBe(110000n);
    await expectBooksBalance(h);
  });

  // D2 (regression test).
  it('REFUND: only a supervisor may flag the extra for refund; an accountant can then pay it out', async () => {
    const file = await standardFile();
    // A collection agent can never create a refundable balance (Beta audit:
    // the fabricated-overpayment → refund path).
    const byAgent = await post(h, h.agent, file.fileId, { amount: '110000', remainderDisposition: { kind: 'REFUND' } });
    expect(byAgent.status).toBe(422);
    expect(byAgent.body.error?.code).toBe('REFUND_DISPOSITION_REQUIRES_SUPERVISOR');
    expect(await readAdvances(h)).toEqual([]);

    const res = await post(h, h.manager, file.fileId, { amount: '110000', remainderDisposition: { kind: 'REFUND' } });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(await readAdvances(h)).toEqual(expect.arrayContaining([expect.objectContaining({ amount: '10000', usedAmount: '0' })]));
    await expectBooksBalance(h);

    const refund = await h.call(h.accounting, 'POST', '/refunds', {
      customerId: h.customer.id,
      fileId: file.fileId,
      amount: '10000',
      currency: 'TRY',
      reason: 'overpayment returned',
      method: 'TRANSFER',
    });
    expect(refund.status, JSON.stringify(refund.body)).toBe(201);
    const refundId = refund.body['id'] as string;
    expect(await h.prisma.refund.count({ where: { id: refundId } })).toBe(1);
    const ledger = await readLedger(h, { fileId: file.fileId });
    expect(ledger.filter((e) => e.entryType === 'REFUND')).toEqual([expect.objectContaining({ debit: '10000', sourceId: refundId })]);
    expect(await h.prisma.auditLog.count({ where: { action: 'refund.issue', entityId: refundId } })).toBe(1);
    await expectBooksBalance(h);
  });

  // D3 (regression test).
  it('OFFSET: the extra settles another open file of the same customer', async () => {
    const source = await standardFile();
    const target = await createActiveFile(h, '50000', { planType: 'EQUAL', count: 1, intervalType: 'MONTHLY', firstDueDate: day(30) });

    const res = await post(h, h.accounting, source.fileId, {
      amount: '110000',
      remainderDisposition: { kind: 'OFFSET', targetFileId: target.fileId },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);

    // The target's installment actually received the 100.00 …
    expect((await readInstallments(h, target.planId)).map((i) => [i.paidAmount, i.status])).toEqual([['10000', 'PARTIAL']]);
    // … and the target's ledger shows the credit.
    const targetCredits = cashMovements(await readLedger(h, { fileId: target.fileId })).reduce((s, e) => s + BigInt(e.credit) - BigInt(e.debit), 0n);
    expect(targetCredits).toBe(10000n);
    await expectBooksBalance(h);
  });

  it('OFFSET to a file that is not an open file of this customer is refused, writing nothing', async () => {
    const source = await standardFile();
    const draftId = (
      await h.call(h.agent, 'POST', '/files', { customerId: h.customer.id, branchId: h.branch.id, type: 'TEDAVI', currency: 'TRY', totalAmount: '50000' })
    ).body['id'] as string;
    const res = await post(h, h.accounting, source.fileId, { amount: '110000', remainderDisposition: { kind: 'OFFSET', targetFileId: draftId } });
    expect(res.status).toBe(422);
    expect(res.body.error?.code).toBe('OFFSET_TARGET_INVALID');
    await nothingWritten(source.fileId);
  });
});

const seedAdvance = async (amount: string) =>
  h.prisma.customerAdvance.create({ data: { customerId: h.customer.id, amount, currency: 'TRY' } });

describe('refunds', () => {
  // An advance of 100.00 created directly: these tests are about refunds,
  // not about how the advance came to exist (see D1/D2 for that path).
  const withAdvance = async (): Promise<ActiveFile> => {
    const file = await standardFile();
    await seedAdvance('100.00');
    return file;
  };
  const refund = (fileId: string, amount: string, currency = 'TRY') =>
    h.call(h.accounting, 'POST', '/refunds', { customerId: h.customer.id, fileId, amount, currency, reason: 'refund', method: 'TRANSFER' });
  const pool = async (): Promise<bigint> =>
    (await readAdvances(h)).filter((a) => a.voidedAt === null).reduce((s, a) => s + BigInt(a.amount) - BigInt(a.usedAmount), 0n);

  it('refusing more than the available advance balance, or in another currency, writes nothing', async () => {
    const file = await withAdvance();
    const before = await pool();
    const tooMuch = await refund(file.fileId, (before + 1n).toString());
    expect(tooMuch.status).toBe(422);
    expect(tooMuch.body.error?.code).toBe('INSUFFICIENT_ADVANCE_BALANCE');
    const usd = await refund(file.fileId, '100', 'USD');
    expect(usd.body.error?.code).toBe('INSUFFICIENT_ADVANCE_BALANCE');
    expect(await pool()).toBe(before);
    expect((await readLedger(h, { fileId: file.fileId })).filter((e) => e.entryType === 'REFUND')).toHaveLength(0);
  });

  it('five simultaneous refunds against one advance balance never overdraw it', async () => {
    const file = await withAdvance();
    const available = await pool();
    // Sized so exactly two fit: 2 × each ≤ available < 3 × each.
    const each = available / 3n + 1n;
    const expectedWins = 2;

    const results = await Promise.all(Array.from({ length: 5 }, () => refund(file.fileId, each.toString())));
    const won = results.filter((r) => r.status === 201);
    const lost = results.filter((r) => r.status !== 201);
    expect(won).toHaveLength(expectedWins);
    for (const r of lost) expect(r.body.error?.code, JSON.stringify(r.body)).toBe('INSUFFICIENT_ADVANCE_BALANCE');

    expect(await pool()).toBe(available - BigInt(expectedWins) * each);
    expect(await pool()).toBeGreaterThanOrEqual(0n);
    const advances = await readAdvances(h);
    for (const a of advances) expect(BigInt(a.usedAmount)).toBeLessThanOrEqual(BigInt(a.amount));
    expect(await h.prisma.refund.count({ where: { customerId: h.customer.id, id: { in: won.map((r) => r.body['id'] as string) } } })).toBe(expectedWins);
    expect((await readLedger(h, { fileId: file.fileId })).filter((e) => e.entryType === 'REFUND')).toHaveLength(expectedWins);

    // The reconciliation check that governs this invariant. (The full oracle
    // would also report D5 for the refund ledger rows — pinned separately.)
    const { checkAdvanceUsedAmount } = await import('../src/services/reconciliation.service.js');
    await checkAdvanceUsedAmount();
    const overdrawn = await h.prisma.reconciliationFinding.count({
      where: { checkName: 'ADVANCE_USED_AMOUNT', entityId: { in: advances.map((a) => a.id) } },
    });
    expect(overdrawn).toBe(0);
  });

  it('only ACCOUNTING / GENERAL_MANAGER with REFUND_ISSUE may refund', async () => {
    const file = await withAdvance();
    const res = await h.call(h.manager, 'POST', '/refunds', {
      customerId: h.customer.id,
      fileId: file.fileId,
      amount: '100',
      currency: 'TRY',
      reason: 'not allowed',
      method: 'CASH',
    });
    expect(res.status).toBe(403);
    expect(res.body.error?.code).toBe('ROLE_NOT_ELIGIBLE');
  });
});

describe('applying an advance to another file', () => {
  it('allocates through the engine, draws the advance down, and books ADVANCE_APPLIED', async () => {
    const advance = await seedAdvance('100.00');
    const target = await createActiveFile(h, '50000', { planType: 'EQUAL', count: 1, intervalType: 'MONTHLY', firstDueDate: day(30) });

    const res = await h.call(h.accounting, 'POST', '/advances/apply', { advanceId: advance.id, fileId: target.fileId, amount: '10000' }, `${h.tag}-${randomUUID()}`);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body['appliedAmount']).toBe('10000');

    expect((await readInstallments(h, target.planId)).map((i) => [i.paidAmount, i.status])).toEqual([['10000', 'PARTIAL']]);
    expect((await readAdvances(h)).find((a) => a.id === advance.id)?.usedAmount).toBe('10000');
    expect((await readLedger(h, { fileId: target.fileId })).map((e) => [e.entryType, e.debit, e.credit])).toEqual([
      ['DEBT', '50000', '0'],
      ['ADVANCE_APPLIED', '0', '10000'],
    ]);
    await expectBooksBalance(h);
  });
});

// ── Isolated probes of the ledger model (see the defect notes) ────────────

describe('ledger model (D1–D6 regression tests)', () => {
  // D2 (regression test).
  it('an overpayment banked as ADVANCE passes the nightly INV-2 check', async () => {
    const file = await standardFile();
    const res = await post(h, h.agent, file.fileId, { amount: '110000', remainderDisposition: { kind: 'ADVANCE' } });
    expect(res.status).toBe(201);
    await expectBooksBalance(h);
  });

  // D4 (regression test).
  // Isolated from D1: measures only what the application itself changes.
  it('applying an advance moves credit between the customer’s own accounts — it adds no cash', async () => {
    const source = await standardFile();
    await post(h, h.agent, source.fileId, { amount: '110000', remainderDisposition: { kind: 'ADVANCE' } });
    const advance = (await readAdvances(h)).find((a) => a.sourceCollectionId !== null);
    const target = await createActiveFile(h, '50000', { planType: 'EQUAL', count: 1, intervalType: 'MONTHLY', firstDueDate: day(30) });
    const netCredits = async (): Promise<bigint> =>
      (await readLedger(h, { customerId: h.customer.id })).reduce((s, e) => s + BigInt(e.credit) - BigInt(e.debit), 0n);

    const before = await netCredits();
    const applied = await h.call(h.accounting, 'POST', '/advances/apply', { advanceId: advance?.id, fileId: target.fileId, amount: '10000' });
    expect(applied.status).toBe(201);
    expect(await netCredits()).toBe(before);
  });

  // D5 (regression test).
  it('a refund paid out of an advance does not change an ACTIVE file’s outstanding balance', async () => {
    const file = await standardFile(); // ACTIVE, nothing paid
    await seedAdvance('50.00');
    const res = await h.call(h.accounting, 'POST', '/refunds', {
      customerId: h.customer.id,
      fileId: file.fileId,
      amount: '5000',
      currency: 'TRY',
      reason: 'advance returned',
      method: 'TRANSFER',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    await expectBooksBalance(h);
  });

  // D6 (regression test).
  it('cancelling an overpaid collection also voids the advance it created', async () => {
    const file = await standardFile();
    const posted = await post(h, h.agent, file.fileId, { amount: '110000', remainderDisposition: { kind: 'ADVANCE' } });
    const collectionId = posted.body['id'] as string;
    expect((await h.call(h.accounting, 'POST', `/collections/${collectionId}/cancel`, { reason: 'bounced transfer' })).status).toBe(200);

    // The payment never happened: no advance from it may remain spendable.
    const fromIt = (await readAdvances(h)).filter((a) => a.sourceCollectionId === collectionId);
    expect(fromIt).toHaveLength(1);
    expect(fromIt[0]?.voidedAt).not.toBeNull();
    const spendable = fromIt.filter((a) => a.voidedAt === null).reduce((s, a) => s + BigInt(a.amount) - BigInt(a.usedAmount), 0n);
    expect(spendable).toBe(0n);

    // Each reversal mirrors what it reverses: the 1000.00 COLLECTION and the
    // 100.00 ADVANCE_IN — net zero for a payment that never happened.
    const ledger = cashMovements(await readLedger(h, { customerId: h.customer.id }));
    expect(ledger.reduce((s, e) => s + BigInt(e.credit) - BigInt(e.debit), 0n)).toBe(0n);
    const refund = await h.call(h.accounting, 'POST', '/refunds', {
      customerId: h.customer.id,
      fileId: file.fileId,
      amount: '10000',
      currency: 'TRY',
      reason: 'should be impossible',
      method: 'TRANSFER',
    });
    expect(refund.body.error?.code).toBe('INSUFFICIENT_ADVANCE_BALANCE');
    await expectBooksBalance(h);
  });

  it('cancelling is refused once any of the banked advance was used — nothing changes', async () => {
    const file = await standardFile();
    const posted = await post(h, h.agent, file.fileId, { amount: '110000', remainderDisposition: { kind: 'ADVANCE' } });
    const collectionId = posted.body['id'] as string;
    const refund = await h.call(h.accounting, 'POST', '/refunds', {
      customerId: h.customer.id,
      fileId: file.fileId,
      amount: '2500',
      currency: 'TRY',
      reason: 'part returned',
      method: 'TRANSFER',
    });
    expect(refund.status).toBe(201);
    const ledgerBefore = await readLedger(h, { customerId: h.customer.id });

    const res = await h.call(h.accounting, 'POST', `/collections/${collectionId}/cancel`, { reason: 'too late' });
    expect(res.status).toBe(422);
    expect(res.body.error?.code).toBe('COLLECTION_ADVANCE_IN_USE');
    expect((await h.prisma.collection.findUniqueOrThrow({ where: { id: collectionId } })).cancelledAt).toBeNull();
    expect((await readAdvances(h)).every((a) => a.voidedAt === null)).toBe(true);
    expect(await readLedger(h, { customerId: h.customer.id })).toEqual(ledgerBefore);
    await expectBooksBalance(h);
  });

  it('a collection funded by an advance cannot be cancelled', async () => {
    const advance = await seedAdvance('100.00');
    const target = await createActiveFile(h, '50000', { planType: 'EQUAL', count: 1, intervalType: 'MONTHLY', firstDueDate: day(30) });
    const applied = await h.call(h.accounting, 'POST', '/advances/apply', { advanceId: advance.id, fileId: target.fileId, amount: '10000' });
    const funded = applied.body['collectionId'] as string;

    const res = await h.call(h.accounting, 'POST', `/collections/${funded}/cancel`, { reason: 'undo' });
    expect(res.status).toBe(422);
    expect(res.body.error?.code).toBe('ADVANCE_FUNDED_COLLECTION_NOT_CANCELLABLE');
    expect((await h.prisma.collection.findUniqueOrThrow({ where: { id: funded } })).cancelledAt).toBeNull();
    await expectBooksBalance(h);
  });

  it('OFFSET larger than the target owes: the target is settled, the rest stays in the advance', async () => {
    const source = await standardFile();
    const target = await createActiveFile(h, '5000', { planType: 'EQUAL', count: 1, intervalType: 'MONTHLY', firstDueDate: day(30) });
    const res = await post(h, h.accounting, source.fileId, {
      amount: '110000',
      remainderDisposition: { kind: 'OFFSET', targetFileId: target.fileId },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect((await readInstallments(h, target.planId)).map((i) => [i.paidAmount, i.status])).toEqual([['5000', 'PAID_EARLY']]);
    const advance = (await readAdvances(h)).find((a) => a.sourceCollectionId === res.body['id']);
    expect(advance).toMatchObject({ amount: '10000', usedAmount: '5000' });
    await expectBooksBalance(h);
  });

  it('opposite OFFSETs at the same instant (A→B while B→A) never deadlock', async () => {
    // Both postings lock both files, lower id first (postCollectionCore), so
    // one simply waits for the other. Possible outcomes: both succeed, or the
    // second finds its target already settled by the first and is refused
    // cleanly (OFFSET_TARGET_INVALID). A deadlock would surface as a 500.
    let succeeded = 0;
    for (let pair = 0; pair < 5; pair++) {
      const plan = { planType: 'EQUAL' as const, count: 1, intervalType: 'MONTHLY' as const, firstDueDate: day(30) };
      const a = await createActiveFile(h, '30000', plan);
      const b = await createActiveFile(h, '30000', plan);
      const results = await Promise.all([
        post(h, h.accounting, a.fileId, { amount: '30100', remainderDisposition: { kind: 'OFFSET', targetFileId: b.fileId } }),
        post(h, h.accounting, b.fileId, { amount: '30100', remainderDisposition: { kind: 'OFFSET', targetFileId: a.fileId } }),
      ]);
      for (const r of results) {
        expect([201, 422], JSON.stringify(r.body)).toContain(r.status);
        if (r.status === 422) expect(r.body.error?.code).toBe('OFFSET_TARGET_INVALID');
        if (r.status === 201) succeeded += 1;
      }
      expect(results.some((r) => r.status === 201)).toBe(true);
    }
    expect(succeeded).toBeGreaterThanOrEqual(5);
    await expectBooksBalance(h);
  });
});
