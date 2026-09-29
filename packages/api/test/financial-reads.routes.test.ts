import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createActiveFile, day, post, setupHarness, type Actor, type Harness } from './support/moneyHarness.js';

// The two read-only views over the financial engine (financialReads.service.ts):
//   GET /customers/:id/advances   what a refund / an application can draw on
//   GET /collections/:id          allocations + why it cannot be corrected
// Through the real app, against live Postgres/Redis, with every figure
// produced by the real posting / refund / apply / cancel routes.

let h: Harness;
let otherAgent: Actor; // same branch, but the customer is not assigned to them
let admin: Actor;

beforeAll(async () => {
  h = await setupHarness('FREAD');
  const { signAccessToken } = await import('../src/security/jwt.js');
  const make = async (role: 'COLLECTION_AGENT' | 'SYSTEM_ADMIN', name: string, branchId: string | null): Promise<Actor> => {
    const user = await h.prisma.user.create({
      data: { email: `${h.tag.toLowerCase()}-${name}@example.com`, passwordHash: 'x', fullName: `${h.tag} ${name}`, role, branchId },
    });
    const session = await h.prisma.session.create({
      data: { userId: user.id, refreshTokenHash: `${h.tag}-${name}-${randomUUID()}`, familyId: randomUUID(), expiresAt: new Date(Date.now() + 3_600_000), mfaAt: new Date(), stepUpAt: new Date() },
    });
    return { id: user.id, sessionId: session.id, token: await signAccessToken({ sub: user.id, role, branchId, sessionId: session.id, mfa: true }) };
  };
  otherAgent = await make('COLLECTION_AGENT', 'other-agent', h.branch.id);
  admin = await make('SYSTEM_ADMIN', 'admin', null);
}, 60_000);

beforeEach(async () => {
  await h.resetRateLimits();
  await h.freshCustomer();
});

afterAll(async () => {
  for (const actor of [otherAgent, admin]) {
    await h.prisma.session.deleteMany({ where: { userId: actor.id } });
    await h.prisma.user.delete({ where: { id: actor.id } });
  }
  await h.close();
}, 60_000);

type Advances = {
  customerId: string;
  balances: Array<{ currency: string; available: string }>;
  items: Array<{ id: string; amount: string; usedAmount: string; available: string; status: string; source: { receiptNo: string; fileNo: string } | null }>;
};
const advancesOf = async (actor: Actor = h.agent): Promise<Advances> => {
  const res = await h.call(actor, 'GET', `/customers/${h.customer.id}/advances`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as unknown as Advances;
};

type Detail = { amount: string; allocations: Array<{ installmentId: string; amount: string }>; correctionBlockers: string[]; bankedAdvance: unknown };
const detailOf = async (collectionId: string): Promise<Detail> => {
  const res = await h.call(h.agent, 'GET', `/collections/${collectionId}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as unknown as Detail;
};

const oneInstallment = (amount: string, due = 20) => createActiveFile(h, amount, { planType: 'EQUAL', count: 1, intervalType: 'MONTHLY', firstDueDate: day(due) });

describe('GET /customers/:id/advances', () => {
  it('shows exactly what refunds and applications leave: banked → partly refunded → applied → used up', async () => {
    const paid = await oneInstallment('100000');
    const target = await oneInstallment('50000', 40);

    // 1 200.00 on a 1 000.00 file: 200.00 banked as an advance.
    const posted = await post(h, h.agent, paid.fileId, { amount: '120000', remainderDisposition: { kind: 'ADVANCE' } });
    expect(posted.status).toBe(201);
    let adv = await advancesOf();
    expect(adv.balances).toEqual([{ currency: 'TRY', available: '20000' }]);
    expect(adv.items).toHaveLength(1);
    expect(adv.items[0]).toMatchObject({ amount: '20000', usedAmount: '0', available: '20000', status: 'AVAILABLE' });
    expect(adv.items[0]?.source?.receiptNo).toBe(posted.body['receiptNo']);

    // Refund 50.00 (accounting, PERM+2FA) — the balance the screen shows drops.
    const refund = await h.call(h.accounting, 'POST', '/refunds', {
      customerId: h.customer.id, fileId: paid.fileId, amount: '5000', currency: 'TRY', reason: 'Müşteri talebi', method: 'TRANSFER',
    });
    expect(refund.status, JSON.stringify(refund.body)).toBe(201);
    adv = await advancesOf();
    expect(adv.balances).toEqual([{ currency: 'TRY', available: '15000' }]);
    expect(adv.items[0]).toMatchObject({ usedAmount: '5000', available: '15000', status: 'AVAILABLE' });

    // Apply the remaining 150.00 to the other file.
    const applied = await h.call(h.agent, 'POST', '/advances/apply', { advanceId: adv.items[0]?.id, fileId: target.fileId, amount: '15000' });
    expect(applied.status, JSON.stringify(applied.body)).toBe(201);
    adv = await advancesOf();
    expect(adv.balances).toEqual([]);
    expect(adv.items[0]).toMatchObject({ usedAmount: '20000', available: '0', status: 'USED' });

    // The number shown is the number the engine enforces: one kuruş more is refused.
    const over = await h.call(h.accounting, 'POST', '/refunds', {
      customerId: h.customer.id, fileId: paid.fileId, amount: '1', currency: 'TRY', reason: 'x', method: 'CASH',
    });
    expect(over.status).toBe(422);
    expect(over.body.error?.code).toBe('INSUFFICIENT_ADVANCE_BALANCE');
  });

  it('a voided advance (its payment was cancelled) is history, not balance', async () => {
    const file = await oneInstallment('30000');
    const posted = await post(h, h.agent, file.fileId, { amount: '40000', remainderDisposition: { kind: 'ADVANCE' } });
    expect((await advancesOf()).balances).toEqual([{ currency: 'TRY', available: '10000' }]);
    const cancelled = await h.call(h.manager, 'POST', `/collections/${posted.body['id'] as string}/cancel`, { reason: 'Yanlış dosya' });
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    const adv = await advancesOf();
    expect(adv.balances).toEqual([]);
    expect(adv.items[0]).toMatchObject({ status: 'VOIDED', available: '0' });
  });

  it('scope: another agent gets 404 (not "no advances"), SYSTEM_ADMIN 403, unknown id 404, bad id 400', async () => {
    const file = await oneInstallment('10000');
    await post(h, h.agent, file.fileId, { amount: '15000', remainderDisposition: { kind: 'ADVANCE' } });
    expect((await h.call(otherAgent, 'GET', `/customers/${h.customer.id}/advances`)).status).toBe(404);
    expect((await h.call(admin, 'GET', `/customers/${h.customer.id}/advances`)).status).toBe(403);
    expect((await h.call(h.agent, 'GET', `/customers/${randomUUID()}/advances`)).status).toBe(404);
    expect((await h.call(h.agent, 'GET', '/customers/nope/advances')).status).toBe(400);
    // Accounting (all branches) sees it.
    expect((await advancesOf(h.accounting)).balances).toEqual([{ currency: 'TRY', available: '5000' }]);
  });
});

describe('GET /collections/:id', () => {
  it('returns the allocations the engine made; another agent gets 404', async () => {
    const file = await createActiveFile(h, '60000', {
      planType: 'CUSTOM', count: 2, intervalType: 'MONTHLY', firstDueDate: day(-5),
      customLines: [{ dueDate: day(-5), amount: '30000' }, { dueDate: day(25), amount: '30000' }],
    });
    const posted = await post(h, h.agent, file.fileId, { amount: '45000' });
    const detail = await detailOf(posted.body['id'] as string);
    expect(detail.amount).toBe('45000');
    expect(detail.allocations.map((a) => a.amount).sort()).toEqual(['15000', '30000']);
    expect(detail.correctionBlockers).toEqual([]);
    expect((await h.call(otherAgent, 'GET', `/collections/${posted.body['id'] as string}`)).status).toBe(404);
  });

  // The blockers are a preview of cancelCollectionCore's refusals. Pin them
  // to the engine: for every kind of collection, the first blocker is
  // exactly the code the real cancel returns, and "no blockers" means the
  // cancel goes through.
  it('correctionBlockers[0] is exactly what the engine refuses with — for every kind of collection', async () => {
    const withDown = await createActiveFile(h, '100000', { planType: 'EQUAL', count: 2, intervalType: 'MONTHLY', firstDueDate: day(30) }, '20000');
    const downPayment = await h.prisma.collection.findFirstOrThrow({ where: { fileId: withDown.fileId, isDownPayment: true } });

    const overpaid = await oneInstallment('10000');
    const target = await oneInstallment('50000', 40);
    const banking = await post(h, h.agent, overpaid.fileId, { amount: '30000', remainderDisposition: { kind: 'ADVANCE' } });
    const adv = (await advancesOf()).items[0];
    const applied = await h.call(h.agent, 'POST', '/advances/apply', { advanceId: adv?.id, fileId: target.fileId, amount: '5000' });
    const fundedByAdvance = applied.body['collectionId'] as string;

    const plain = await post(h, h.agent, target.fileId, { amount: '1000' });
    const twiceCancelled = await post(h, h.agent, target.fileId, { amount: '1000' });
    await h.call(h.manager, 'POST', `/collections/${twiceCancelled.body['id'] as string}/cancel`, { reason: 'ilk iptal' });

    // A plan replaced by a newer one (restructuring, §25 — no API yet) leaves
    // no ACTIVE plan; simulated here directly, since nothing else reaches it.
    const replaced = await oneInstallment('20000');
    const onReplaced = await post(h, h.agent, replaced.fileId, { amount: '1000' });
    await h.prisma.installmentPlan.update({ where: { id: replaced.planId }, data: { status: 'SUPERSEDED' } });

    const cases: Array<[string, string]> = [
      ['plan replaced', onReplaced.body['id'] as string],
      ['down payment', downPayment.id],
      ['advance-funded', fundedByAdvance],
      ['banked advance partly used (file now paid off)', banking.body['id'] as string],
      ['already cancelled', twiceCancelled.body['id'] as string],
      ['plain', plain.body['id'] as string],
    ];
    const seen: string[] = [];
    for (const [label, id] of cases) {
      const { correctionBlockers } = await detailOf(id);
      const res = await h.call(h.manager, 'POST', `/collections/${id}/cancel`, { reason: 'parity check' });
      if (correctionBlockers.length === 0) {
        expect(res.status, `${label}: no blockers, so the engine must accept`).toBe(200);
      } else {
        expect(res.status, `${label}: ${JSON.stringify(res.body)}`).toBe(422);
        expect(res.body.error?.code, label).toBe(correctionBlockers[0]);
      }
      seen.push(...correctionBlockers);
    }
    // Every blocker kind was actually exercised.
    expect(new Set(seen)).toEqual(
      new Set(['DOWN_PAYMENT_NOT_CANCELLABLE', 'ADVANCE_FUNDED_COLLECTION_NOT_CANCELLABLE', 'COLLECTION_ADVANCE_IN_USE', 'NO_ACTIVE_PLAN', 'COLLECTION_ALREADY_CANCELLED']),
    );
  });
});
