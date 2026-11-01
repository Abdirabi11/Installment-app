import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  createActiveFile,
  day,
  expectBooksBalance,
  post,
  readAllocations,
  readInstallments,
  readLedger,
  setupHarness,
  type ActiveFile,
  type Harness,
} from './support/moneyHarness.js';

// Sprint 5 — cancellation (§9.1 "never deletes") and correction (§17),
// through the real routes. Cancelling needs BRANCH_MANAGER / ACCOUNTING / GM
// with COLLECTION_CANCEL — the harness's `accounting` (CANCEL_COLLECTION is
// ACCOUNTING / GENERAL_MANAGER only).

let h: Harness;

beforeAll(async () => {
  h = await setupHarness('CANC');
}, 60_000);

beforeEach(async () => {
  await h.resetRateLimits();
  await h.freshCustomer();
});

afterAll(async () => {
  await h.close();
}, 60_000);

// Three installments of 300.00: one overdue, two in the future.
const threeInstallments = (): Promise<ActiveFile> =>
  createActiveFile(h, '90000', {
    planType: 'CUSTOM',
    count: 3,
    intervalType: 'MONTHLY',
    firstDueDate: day(-10),
    customLines: [
      { dueDate: day(-10), amount: '30000' },
      { dueDate: day(20), amount: '30000' },
      { dueDate: day(50), amount: '30000' },
    ],
  });

const cancel = (collectionId: string, reason = 'entered against the wrong customer', key?: string) =>
  h.call(h.accounting, 'POST', `/collections/${collectionId}/cancel`, { reason }, key);

describe('cancelling a collection', () => {
  it('reverses allocations, writes a REVERSAL ledger entry linked to the original, recomputes statuses; audited; books balance', async () => {
    const file = await threeInstallments();
    const posted = await post(h, h.agent, file.fileId, { amount: '45000' });
    expect(posted.status, JSON.stringify(posted.body)).toBe(201);
    const collectionId = posted.body['id'] as string;
    expect((await readInstallments(h, file.planId)).map((i) => [i.paidAmount, i.status])).toEqual([
      ['30000', 'PAID'],
      ['15000', 'PARTIAL'],
      ['0', 'PENDING'],
    ]);

    const res = await cancel(collectionId);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body['collectionId']).toBe(collectionId);

    const collection = await h.prisma.collection.findUniqueOrThrow({ where: { id: collectionId } });
    expect(collection.cancelledAt).not.toBeNull();
    expect(collection.cancelledById).toBe(h.accounting.id);
    expect(collection.cancellationNote).toBe('entered against the wrong customer');

    // Append-only: originals kept, negated mirrors added.
    expect(await readAllocations(h, collectionId)).toEqual([
      { installmentId: file.installments[0]?.id, amount: '30000', isReversal: false },
      { installmentId: file.installments[1]?.id, amount: '15000', isReversal: false },
      { installmentId: file.installments[1]?.id, amount: '-15000', isReversal: true },
      { installmentId: file.installments[0]?.id, amount: '-30000', isReversal: true },
    ]);

    const ledger = await readLedger(h, { fileId: file.fileId });
    const original = ledger.find((e) => e.entryType === 'COLLECTION');
    const reversal = ledger.find((e) => e.entryType === 'REVERSAL');
    expect(original).toMatchObject({ credit: '45000', sourceId: collectionId });
    expect(reversal).toMatchObject({ debit: '45000', sourceId: collectionId, reversesId: original?.id });

    expect((await readInstallments(h, file.planId)).map((i) => [i.paidAmount, i.status])).toEqual([
      ['0', 'OVERDUE'],
      ['0', 'PENDING'],
      ['0', 'PENDING'],
    ]);

    expect(await h.prisma.auditLog.count({ where: { action: 'collection.cancel', entityId: collectionId } })).toBe(1);
    expect(await h.prisma.domainEventLog.count({ where: { eventType: 'CollectionCancelled', aggregateId: collectionId } })).toBe(1);
    await expectBooksBalance(h);
  });

  it('cancelling twice is refused and writes nothing more', async () => {
    const file = await threeInstallments();
    const collectionId = (await post(h, h.agent, file.fileId, { amount: '30000' })).body['id'] as string;
    expect((await cancel(collectionId)).status).toBe(200);

    const again = await cancel(collectionId, 'second attempt');
    expect(again.status).toBe(422);
    expect(again.body.error?.code).toBe('COLLECTION_ALREADY_CANCELLED');
    expect((await readLedger(h, { fileId: file.fileId })).filter((e) => e.entryType === 'REVERSAL')).toHaveLength(1);
    expect((await readAllocations(h, collectionId)).filter((a) => a.isReversal)).toHaveLength(1);
    await expectBooksBalance(h);
  });

  it('a retried cancel (same key) replays; it does not count as a second cancellation', async () => {
    const file = await threeInstallments();
    const collectionId = (await post(h, h.agent, file.fileId, { amount: '30000' })).body['id'] as string;
    const key = `${h.tag}-cancel-${randomUUID()}`;
    const first = await cancel(collectionId, 'typo', key);
    const retry = await cancel(collectionId, 'typo', key);
    expect(first.status).toBe(200);
    expect(retry.status).toBe(200);
    expect(retry.body).toEqual(first.body);
    expect((await readLedger(h, { fileId: file.fileId })).filter((e) => e.entryType === 'REVERSAL')).toHaveLength(1);
  });

  it('cancelling the payment that completed a file reopens the file', async () => {
    const file = await createActiveFile(h, '30000', { planType: 'EQUAL', count: 1, intervalType: 'MONTHLY', firstDueDate: day(15) });
    const collectionId = (await post(h, h.agent, file.fileId, { amount: '30000' })).body['id'] as string;
    expect((await h.prisma.receivableFile.findUniqueOrThrow({ where: { id: file.fileId } })).status).toBe('COMPLETED');

    expect((await cancel(collectionId)).status).toBe(200);
    expect((await h.prisma.receivableFile.findUniqueOrThrow({ where: { id: file.fileId } })).status).toBe('ACTIVE');
    expect((await readInstallments(h, file.planId)).map((i) => [i.paidAmount, i.status])).toEqual([['0', 'PENDING']]);
    await expectBooksBalance(h);
  });

  it('only a permitted, stepped-up role may cancel', async () => {
    const file = await threeInstallments();
    const collectionId = (await post(h, h.agent, file.fileId, { amount: '30000' })).body['id'] as string;
    const byAgent = await h.call(h.agent, 'POST', `/collections/${collectionId}/cancel`, { reason: 'not mine to cancel' });
    expect(byAgent.status).toBe(403);
    expect(byAgent.body.error?.code).toBe('ROLE_NOT_ELIGIBLE');
    expect((await h.prisma.collection.findUniqueOrThrow({ where: { id: collectionId } })).cancelledAt).toBeNull();
  });

  it('a down payment cannot be cancelled like an ordinary collection (it would break INV-1)', async () => {
    const file = await createActiveFile(
      h,
      '100000',
      { planType: 'EQUAL', count: 2, intervalType: 'MONTHLY', firstDueDate: day(30) },
      '20000',
    );
    const downPayment = await h.prisma.collection.findFirstOrThrow({ where: { fileId: file.fileId, isDownPayment: true } });

    const res = await cancel(downPayment.id, 'customer disputes the down payment');
    expect(res.status, JSON.stringify(res.body)).toBe(422);
    expect(res.body.error?.code).toBe('DOWN_PAYMENT_NOT_CANCELLABLE');
    expect((await h.prisma.collection.findUniqueOrThrow({ where: { id: downPayment.id } })).cancelledAt).toBeNull();
    expect((await readLedger(h, { fileId: file.fileId })).filter((e) => e.entryType === 'REVERSAL')).toHaveLength(0);
    await expectBooksBalance(h);
  });
});

describe('correcting a collection (§17: cancel + post-new, one transaction)', () => {
  it('cancels the original and posts the replacement linked by replacesId; both audited; books balance', async () => {
    const file = await threeInstallments();
    const wrongId = (await post(h, h.agent, file.fileId, { amount: '30000' })).body['id'] as string;

    const res = await h.call(h.accounting, 'POST', `/files/${file.fileId}/collections/${wrongId}/correct`, {
      amount: '20000',
      paidAt: day(0),
      method: 'CASH',
      mode: { kind: 'AUTO' },
      reason: 'cashier keyed 300 instead of 200',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const replacementId = res.body['id'] as string;
    expect(res.body['replacesId']).toBe(wrongId);

    expect((await h.prisma.collection.findUniqueOrThrow({ where: { id: wrongId } })).cancelledAt).not.toBeNull();
    expect(await readAllocations(h, replacementId)).toEqual([
      { installmentId: file.installments[0]?.id, amount: '20000', isReversal: false },
    ]);
    const ledger = await readLedger(h, { fileId: file.fileId });
    expect(ledger.map((e) => [e.entryType, e.debit, e.credit])).toEqual([
      ['DEBT', '90000', '0'],
      ['COLLECTION', '0', '30000'],
      ['REVERSAL', '30000', '0'],
      ['COLLECTION', '0', '20000'],
    ]);
    // 100,00 short: carried to the next installment (§8.1), so not overdue.
    expect((await readInstallments(h, file.planId))[0]).toMatchObject({ paidAmount: '20000', status: 'PARTIAL' });

    expect(await h.prisma.auditLog.count({ where: { action: 'collection.cancel', entityId: wrongId } })).toBe(1);
    expect(await h.prisma.auditLog.count({ where: { action: 'collection.correct', entityId: replacementId } })).toBe(1);
    await expectBooksBalance(h);
  });

  it('if the replacement is invalid, the cancellation rolls back too — nothing changes', async () => {
    const file = await threeInstallments();
    const originalId = (await post(h, h.agent, file.fileId, { amount: '30000' })).body['id'] as string;
    const ledgerBefore = await readLedger(h, { fileId: file.fileId });

    const res = await h.call(h.accounting, 'POST', `/files/${file.fileId}/collections/${originalId}/correct`, {
      amount: '10000',
      paidAt: day(0),
      method: 'CASH',
      // 99999 exceeds what this installment can take — the replacement is refused.
      mode: { kind: 'MANUAL', splits: [{ installmentId: file.installments[1]?.id, amount: '99999' }] },
      reason: 'attempted correction',
    });
    expect(res.status).toBe(422);

    expect((await h.prisma.collection.findUniqueOrThrow({ where: { id: originalId } })).cancelledAt).toBeNull();
    expect(await h.prisma.collection.count({ where: { fileId: file.fileId } })).toBe(1);
    expect(await readLedger(h, { fileId: file.fileId })).toEqual(ledgerBefore);
    expect((await readAllocations(h, originalId)).filter((a) => a.isReversal)).toHaveLength(0);
    await expectBooksBalance(h);
  });

  it('refuses a correction naming a different file than the collection belongs to', async () => {
    const file = await threeInstallments();
    const other = await threeInstallments();
    const collectionId = (await post(h, h.agent, file.fileId, { amount: '30000' })).body['id'] as string;

    const res = await h.call(h.accounting, 'POST', `/files/${other.fileId}/collections/${collectionId}/correct`, {
      amount: '30000',
      paidAt: day(0),
      method: 'CASH',
      mode: { kind: 'AUTO' },
      reason: 'wrong file',
    });
    expect(res.status).toBe(422);
    expect(res.body.error?.code).toBe('COLLECTION_NOT_IN_FILE');
    expect((await h.prisma.collection.findUniqueOrThrow({ where: { id: collectionId } })).cancelledAt).toBeNull();
    await expectBooksBalance(h);
  });
});
