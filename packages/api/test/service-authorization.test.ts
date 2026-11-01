import { randomUUID } from 'node:crypto';

import { applyAdvanceSchema, issueRefundSchema, postCollectionSchema } from '@alacak-takip/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createActiveFile, day, expectBooksBalance, post, readAdvances, setupHarness, type Actor, type Harness } from './support/moneyHarness.js';

// Defence in depth: cancel collection, correct collection, issue refund and
// apply advance authorize inside the service (authorizeOperation), not only
// at the route. These tests call the services directly — the way the dev
// seeder once did, which is how it slipped past the role rules — and prove
// the same 403 + PERMISSION_DENIED path applies there: branch staff refused
// on role, ACCOUNTING / GENERAL_MANAGER without the grant refused on the
// grant, and an allowed caller succeeds.

type AuthContext = import('../src/security/authContext.js').AuthContext;
type Services = {
  cancelCollection: typeof import('../src/services/collection.service.js').cancelCollection;
  correctCollection: typeof import('../src/services/collection.service.js').correctCollection;
  issueRefund: typeof import('../src/services/financial.service.js').issueRefund;
  applyAdvance: typeof import('../src/services/financial.service.js').applyAdvance;
};

let h: Harness;
let svc: Services;
const META = { ip: '127.0.0.1', userAgent: 'service-authorization.test' };
const PLAN = { planType: 'EQUAL' as const, count: 3, intervalType: 'MONTHLY' as const, firstDueDate: day(10) };

beforeAll(async () => {
  h = await setupHarness('SVCAUTH');
  const collections = await import('../src/services/collection.service.js');
  const financial = await import('../src/services/financial.service.js');
  svc = {
    cancelCollection: collections.cancelCollection,
    correctCollection: collections.correctCollection,
    issueRefund: financial.issueRefund,
    applyAdvance: financial.applyAdvance,
  };
}, 60_000);

beforeEach(async () => {
  await h.freshCustomer();
  await h.resetRateLimits();
});

afterAll(async () => {
  await h.close();
}, 60_000);

const authOf = async (actor: Actor): Promise<AuthContext> => {
  const user = await h.prisma.user.findUniqueOrThrow({ where: { id: actor.id } });
  return { userId: user.id, role: user.role, branchId: user.branchId, sessionId: actor.sessionId };
};

const denials = (actor: Actor, operation: string): Promise<number> =>
  h.prisma.auditLog.count({ where: { userId: actor.id, action: 'authz.permission_denied', entityId: operation } });

// The service throws the same ForbiddenError the route turns into a 403,
// and writes one PERMISSION_DENIED row for the user and operation.
const expectServiceRefusal = async (actor: Actor, operation: string, code: string, attempt: (auth: AuthContext) => Promise<unknown>): Promise<void> => {
  const before = await denials(actor, operation);
  const error: unknown = await attempt(await authOf(actor)).then(
    () => null,
    (e: unknown) => e,
  );
  expect(error, `${operation} should be refused`).toMatchObject({ name: 'ForbiddenError', code });
  expect(await denials(actor, operation)).toBe(before + 1);
};

const branchStaff = (): Array<[string, Actor]> => [
  ['COLLECTION_AGENT', h.agent],
  ['BRANCH_MANAGER', h.manager],
];

const collectionOf = async (fileId: string, amount: string): Promise<string> => {
  const res = await post(h, h.agent, fileId, { amount });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body['id'] as string;
};

const withAdvance = async (): Promise<{ fileId: string; advanceId: string }> => {
  const file = await createActiveFile(h, '30000', { ...PLAN, count: 1 });
  const paid = await post(h, h.agent, file.fileId, { amount: '40000', remainderDisposition: { kind: 'ADVANCE' } });
  expect(paid.status, JSON.stringify(paid.body)).toBe(201);
  const advance = (await readAdvances(h)).find((a) => a.sourceCollectionId === paid.body['id']);
  if (!advance) throw new Error('no advance banked');
  return { fileId: file.fileId, advanceId: advance.id };
};

describe('cancelCollection (service) — CANCEL_COLLECTION + COLLECTION_CANCEL', () => {
  it('branch staff are refused on role, the GM without the grant on the grant; nothing is cancelled', async () => {
    const file = await createActiveFile(h, '90000', PLAN);
    const id = await collectionOf(file.fileId, '30000');
    for (const [, actor] of branchStaff()) {
      await expectServiceRefusal(actor, 'CANCEL_COLLECTION', 'ROLE_NOT_ELIGIBLE', (auth) =>
        svc.cancelCollection(auth, id, 'service probe', undefined, META, new Date()),
      );
    }
    await expectServiceRefusal(h.gm, 'CANCEL_COLLECTION', 'PERMISSION_MISSING', (auth) =>
      svc.cancelCollection(auth, id, 'service probe', undefined, META, new Date()),
    );
    expect((await h.prisma.collection.findUniqueOrThrow({ where: { id } })).cancelledAt).toBeNull();
  });

  it('accounting holding the grant cancels', async () => {
    const file = await createActiveFile(h, '90000', PLAN);
    const id = await collectionOf(file.fileId, '30000');
    await svc.cancelCollection(await authOf(h.accounting), id, 'yanlış dosya', undefined, META, new Date());
    expect((await h.prisma.collection.findUniqueOrThrow({ where: { id } })).cancelledById).toBe(h.accounting.id);
    await expectBooksBalance(h);
  });
});

describe('correctCollection (service) — CANCEL_COLLECTION + COLLECTION_CANCEL', () => {
  const replacement = postCollectionSchema.parse({ amount: '20000', paidAt: day(0), method: 'CASH', mode: { kind: 'AUTO' } });

  it('branch staff are refused on role, the GM without the grant on the grant; nothing is replaced', async () => {
    const file = await createActiveFile(h, '90000', PLAN);
    const id = await collectionOf(file.fileId, '30000');
    for (const [, actor] of branchStaff()) {
      await expectServiceRefusal(actor, 'CANCEL_COLLECTION', 'ROLE_NOT_ELIGIBLE', (auth) =>
        svc.correctCollection(auth, file.fileId, id, 'tutar yanlış girildi', replacement, randomUUID(), undefined, META, new Date()),
      );
    }
    await expectServiceRefusal(h.gm, 'CANCEL_COLLECTION', 'PERMISSION_MISSING', (auth) =>
      svc.correctCollection(auth, file.fileId, id, 'tutar yanlış girildi', replacement, randomUUID(), undefined, META, new Date()),
    );
    expect((await h.prisma.collection.findUniqueOrThrow({ where: { id } })).cancelledAt).toBeNull();
    expect(await h.prisma.collection.count({ where: { replacesId: id } })).toBe(0);
  });

  it('accounting holding the grant corrects', async () => {
    const file = await createActiveFile(h, '90000', PLAN);
    const id = await collectionOf(file.fileId, '30000');
    const corrected = await svc.correctCollection(await authOf(h.accounting), file.fileId, id, 'tutar yanlış girildi', replacement, randomUUID(), undefined, META, new Date());
    expect(corrected.replacesId).toBe(id);
    await expectBooksBalance(h);
  });
});

describe('issueRefund (service) — ISSUE_REFUND + REFUND_ISSUE', () => {
  const refundOf = (fileId: string) =>
    issueRefundSchema.parse({ customerId: h.customer.id, fileId, amount: '1000', currency: 'TRY', reason: 'fazla ödeme iadesi', method: 'CASH' });

  it('branch staff are refused on role, the GM without the grant on the grant; nothing is refunded', async () => {
    const { fileId } = await withAdvance();
    for (const [, actor] of branchStaff()) {
      await expectServiceRefusal(actor, 'ISSUE_REFUND', 'ROLE_NOT_ELIGIBLE', (auth) => svc.issueRefund(auth, refundOf(fileId), undefined, META, new Date()));
    }
    await expectServiceRefusal(h.gm, 'ISSUE_REFUND', 'PERMISSION_MISSING', (auth) => svc.issueRefund(auth, refundOf(fileId), undefined, META, new Date()));
    expect(await h.prisma.refund.count({ where: { customerId: h.customer.id } })).toBe(0);
  });

  it('accounting holding the grant refunds', async () => {
    const { fileId } = await withAdvance();
    await svc.issueRefund(await authOf(h.accounting), refundOf(fileId), undefined, META, new Date());
    expect(await h.prisma.refund.count({ where: { customerId: h.customer.id } })).toBe(1);
    await expectBooksBalance(h);
  });
});

describe('applyAdvance (service) — APPLY_ADVANCE', () => {
  it('branch staff are refused on role; nothing is applied', async () => {
    const { advanceId } = await withAdvance();
    const target = await createActiveFile(h, '50000', { ...PLAN, count: 1 });
    const input = applyAdvanceSchema.parse({ advanceId, fileId: target.fileId, amount: '1000' });
    for (const [, actor] of branchStaff()) {
      await expectServiceRefusal(actor, 'APPLY_ADVANCE', 'ROLE_NOT_ELIGIBLE', (auth) => svc.applyAdvance(auth, input, undefined, META, new Date()));
    }
    expect((await readAdvances(h)).find((a) => a.id === advanceId)?.usedAmount).toBe('0');
  });

  it.each([
    ['ACCOUNTING', () => h.accounting],
    ['GENERAL_MANAGER', () => h.gm],
  ] as const)('%s applies (no grant needed)', async (_role, actor) => {
    const { advanceId } = await withAdvance();
    const target = await createActiveFile(h, '50000', { ...PLAN, count: 1 });
    await svc.applyAdvance(await authOf(actor()), applyAdvanceSchema.parse({ advanceId, fileId: target.fileId, amount: '1000' }), undefined, META, new Date());
    expect((await readAdvances(h)).find((a) => a.id === advanceId)?.usedAmount).toBe('1000');
    await expectBooksBalance(h);
  });
});
