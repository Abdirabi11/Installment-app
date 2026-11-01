import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { uniqueTestPhone, uniqueTestTckn, uniqueTestVkn } from './support/identity.js';
import {
  createActiveFile,
  createDraftFile,
  day,
  expectBooksBalance,
  post,
  readAdvances,
  setupHarness,
  type Actor,
  type Harness,
  type Res,
} from './support/moneyHarness.js';

// Client decision, 2026-10-29. Branch staff — COLLECTION_AGENT ("banko") and
// BRANCH_MANAGER — do the day-to-day work of their branch; every financial
// change is ACCOUNTING's or the GENERAL_MANAGER's. One describe per
// restricted operation, through the real routes: both branch roles get 403
// with a PERMISSION_DENIED security row and nothing written; ACCOUNTING and
// the GM succeed (holding the grant where the operation names one).
//
// The branch manager holds the special grants it used to be eligible for
// (COLLECTION_CANCEL from the harness, FILE_CLOSE below): rows from before
// the decision, which must have no effect.
//
// Vade değiştirme, borç azaltma and borç silme left this rule on 2026-11-01:
// they are change requests now, decided by grants — branch staff may be
// granted the right to request them and a branch manager approves vade
// changes of its branch. Covered in change-requests.routes.test.ts.

let h: Harness;
let branchStaff: Array<[string, Actor]>;
let finance: Array<[string, Actor]>;

const PLAN = { planType: 'EQUAL' as const, count: 3, intervalType: 'MONTHLY' as const, firstDueDate: day(10) };

beforeAll(async () => {
  h = await setupHarness('ROLES');
  // Grants the GM needs for the PERM operations; the accountant already has
  // REFUND_ISSUE and COLLECTION_CANCEL from the harness.
  await h.prisma.userPermission.createMany({
    data: [
      { userId: h.gm.id, permission: 'COLLECTION_CANCEL', grantedBy: h.gm.id },
      { userId: h.gm.id, permission: 'REFUND_ISSUE', grantedBy: h.gm.id },
      { userId: h.gm.id, permission: 'FILE_CLOSE', grantedBy: h.gm.id },
      { userId: h.accounting.id, permission: 'FILE_CLOSE', grantedBy: h.accounting.id },
      // Pre-decision grant of the branch manager — inert now.
      { userId: h.manager.id, permission: 'FILE_CLOSE', grantedBy: h.manager.id },
    ],
  });
  branchStaff = [
    ['COLLECTION_AGENT', h.agent],
    ['BRANCH_MANAGER', h.manager],
  ];
  finance = [
    ['ACCOUNTING', h.accounting],
    ['GENERAL_MANAGER', h.gm],
  ];
}, 60_000);

beforeEach(async () => {
  await h.freshCustomer();
  await h.resetRateLimits();
});

afterAll(async () => {
  await h.close();
}, 60_000);

const denials = (actor: Actor, operation: string): Promise<number> =>
  h.prisma.auditLog.count({ where: { userId: actor.id, action: 'authz.permission_denied', entityId: operation } });

// 403 ROLE_NOT_ELIGIBLE, and exactly one more PERMISSION_DENIED row for this
// user and operation — the same path every rbacMiddleware denial takes.
const expectRefused = async (actor: Actor, operation: string, attempt: () => Promise<Res>): Promise<void> => {
  const before = await denials(actor, operation);
  const res = await attempt();
  expect(res.status, JSON.stringify(res.body)).toBe(403);
  expect(res.body.error?.code).toBe('ROLE_NOT_ELIGIBLE');
  expect(await denials(actor, operation)).toBe(before + 1);
};

// Banks a 100.00 advance for the current customer: an agent may do this
// (an ADVANCE disposition only records the overpayment).
const withAdvance = async (): Promise<{ fileId: string; advanceId: string }> => {
  const file = await createActiveFile(h, '30000', { ...PLAN, count: 1 });
  const paid = await post(h, h.agent, file.fileId, { amount: '40000', remainderDisposition: { kind: 'ADVANCE' } });
  expect(paid.status, JSON.stringify(paid.body)).toBe(201);
  const advance = (await readAdvances(h)).find((a) => a.sourceCollectionId === paid.body['id']);
  if (!advance) throw new Error('no advance banked');
  return { fileId: file.fileId, advanceId: advance.id };
};

describe('CANCEL_COLLECTION — POST /collections/:id/cancel', () => {
  it('branch staff are refused (the manager despite its COLLECTION_CANCEL grant); accounting and the GM cancel', async () => {
    const file = await createActiveFile(h, '90000', PLAN);
    const collectionId = (await post(h, h.agent, file.fileId, { amount: '30000' })).body['id'] as string;
    for (const [role, actor] of branchStaff) {
      await expectRefused(actor, 'CANCEL_COLLECTION', () => h.call(actor, 'POST', `/collections/${collectionId}/cancel`, { reason: `${role} probe` }));
    }
    expect((await h.prisma.collection.findUniqueOrThrow({ where: { id: collectionId } })).cancelledAt).toBeNull();

    for (const [role, actor] of finance) {
      const id = (await post(h, h.agent, file.fileId, { amount: '10000' })).body['id'] as string;
      const res = await h.call(actor, 'POST', `/collections/${id}/cancel`, { reason: `${role} cancels` });
      expect(res.status, `${role}: ${JSON.stringify(res.body)}`).toBe(200);
      expect((await h.prisma.collection.findUniqueOrThrow({ where: { id } })).cancelledById).toBe(actor.id);
    }
    await expectBooksBalance(h);
  });

  it('accounting without the COLLECTION_CANCEL grant is refused on the grant', async () => {
    const file = await createActiveFile(h, '90000', PLAN);
    const id = (await post(h, h.agent, file.fileId, { amount: '30000' })).body['id'] as string;
    await h.prisma.userPermission.delete({ where: { userId_permission: { userId: h.accounting.id, permission: 'COLLECTION_CANCEL' } } });
    try {
      const res = await h.call(h.accounting, 'POST', `/collections/${id}/cancel`, { reason: 'no grant' });
      expect(res.status).toBe(403);
      expect(res.body.error?.code).toBe('PERMISSION_MISSING');
    } finally {
      await h.prisma.userPermission.create({ data: { userId: h.accounting.id, permission: 'COLLECTION_CANCEL', grantedBy: h.accounting.id } });
    }
  });
});

describe('CANCEL_COLLECTION — POST /files/:fileId/collections/:collectionId/correct', () => {
  const correct = (actor: Actor, fileId: string, collectionId: string) =>
    h.call(actor, 'POST', `/files/${fileId}/collections/${collectionId}/correct`, {
      amount: '20000',
      paidAt: day(0),
      method: 'CASH',
      mode: { kind: 'AUTO' },
      reason: 'cashier keyed the wrong amount',
    });

  it('branch staff are refused; accounting and the GM correct', async () => {
    const file = await createActiveFile(h, '90000', PLAN);
    const original = (await post(h, h.agent, file.fileId, { amount: '30000' })).body['id'] as string;
    for (const [, actor] of branchStaff) {
      await expectRefused(actor, 'CANCEL_COLLECTION', () => correct(actor, file.fileId, original));
    }
    expect((await h.prisma.collection.findUniqueOrThrow({ where: { id: original } })).cancelledAt).toBeNull();
    expect(await h.prisma.collection.count({ where: { replacesId: original } })).toBe(0);

    for (const [role, actor] of finance) {
      const id = (await post(h, h.agent, file.fileId, { amount: '5000' })).body['id'] as string;
      const res = await correct(actor, file.fileId, id);
      expect(res.status, `${role}: ${JSON.stringify(res.body)}`).toBe(201);
      expect(res.body['replacesId']).toBe(id);
    }
    await expectBooksBalance(h);
  });
});

describe('ISSUE_REFUND — POST /refunds', () => {
  it('branch staff are refused; accounting and the GM refund', async () => {
    const { fileId } = await withAdvance();
    const refund = (actor: Actor, amount: string) =>
      h.call(actor, 'POST', '/refunds', { customerId: h.customer.id, fileId, amount, currency: 'TRY', reason: 'overpayment returned', method: 'CASH' });
    for (const [, actor] of branchStaff) {
      await expectRefused(actor, 'ISSUE_REFUND', () => refund(actor, '1000'));
    }
    expect(await h.prisma.refund.count({ where: { customerId: h.customer.id } })).toBe(0);

    for (const [role, actor] of finance) {
      const res = await refund(actor, '1000');
      expect(res.status, `${role}: ${JSON.stringify(res.body)}`).toBe(201);
    }
    expect(await h.prisma.refund.count({ where: { customerId: h.customer.id } })).toBe(2);
    await expectBooksBalance(h);
  });
});

describe('APPLY_ADVANCE — POST /advances/apply', () => {
  it('branch staff are refused; accounting and the GM apply', async () => {
    const { advanceId } = await withAdvance();
    const target = await createActiveFile(h, '50000', { ...PLAN, count: 1 });
    const apply = (actor: Actor) => h.call(actor, 'POST', '/advances/apply', { advanceId, fileId: target.fileId, amount: '1000' });
    for (const [, actor] of branchStaff) {
      await expectRefused(actor, 'APPLY_ADVANCE', () => apply(actor));
    }
    expect((await readAdvances(h)).find((a) => a.id === advanceId)?.usedAmount).toBe('0');

    for (const [role, actor] of finance) {
      const res = await apply(actor);
      expect(res.status, `${role}: ${JSON.stringify(res.body)}`).toBe(201);
    }
    expect((await readAdvances(h)).find((a) => a.id === advanceId)?.usedAmount).toBe('2000');
    await expectBooksBalance(h);
  });

  it('an OFFSET remainder when posting is an advance application: branch staff are refused and nothing is posted', async () => {
    const source = await createActiveFile(h, '30000', { ...PLAN, count: 1 });
    const target = await createActiveFile(h, '50000', { ...PLAN, count: 1 });
    const offset = (actor: Actor) => post(h, actor, source.fileId, { amount: '31000', remainderDisposition: { kind: 'OFFSET', targetFileId: target.fileId } });
    for (const [, actor] of branchStaff) {
      await expectRefused(actor, 'APPLY_ADVANCE', () => offset(actor));
    }
    expect(await h.prisma.collection.count({ where: { fileId: source.fileId, isDownPayment: false } })).toBe(0);

    // Banking the same overpayment (ADVANCE / REFUND) stays branch staff's.
    const banked = await post(h, h.agent, source.fileId, { amount: '31000', remainderDisposition: { kind: 'ADVANCE' } });
    expect(banked.status, JSON.stringify(banked.body)).toBe(201);
  });

  it.each([
    ['ACCOUNTING', () => h.accounting],
    ['GENERAL_MANAGER', () => h.gm],
  ] as const)('%s may post with an OFFSET remainder', async (_role, actor) => {
    const source = await createActiveFile(h, '30000', { ...PLAN, count: 1 });
    const target = await createActiveFile(h, '50000', { ...PLAN, count: 1 });
    const res = await post(h, actor(), source.fileId, { amount: '31000', remainderDisposition: { kind: 'OFFSET', targetFileId: target.fileId } });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    await expectBooksBalance(h);
  });
});

describe('CANCEL_FILE / CLOSE_FILE — POST /files/:id/cancel', () => {
  const cancel = (actor: Actor, fileId: string) => h.call(actor, 'POST', `/files/${fileId}/cancel`, { reason: 'Yanlış müşteriye açılmış dosya' });

  it('a DRAFT file: branch staff are refused; accounting and the GM cancel, no grant needed', async () => {
    const fileId = await createDraftFile(h, '90000');
    for (const [, actor] of branchStaff) {
      await expectRefused(actor, 'CANCEL_FILE', () => cancel(actor, fileId));
    }
    expect((await h.prisma.receivableFile.findUniqueOrThrow({ where: { id: fileId } })).status).toBe('DRAFT');

    for (const [role, actor] of finance) {
      const draft = await createDraftFile(h, '90000');
      await h.prisma.userPermission.deleteMany({ where: { userId: actor.id, permission: 'FILE_CLOSE' } });
      try {
        const res = await cancel(actor, draft);
        expect(res.status, `${role}: ${JSON.stringify(res.body)}`).toBe(200);
        expect(res.body).toMatchObject({ status: 'CANCELLED', fromStatus: 'DRAFT' });
      } finally {
        await h.prisma.userPermission.create({ data: { userId: actor.id, permission: 'FILE_CLOSE', grantedBy: actor.id } });
      }
    }
  });

  it('an ACTIVE file: branch staff are refused (the manager despite FILE_CLOSE); accounting and the GM with FILE_CLOSE cancel', async () => {
    const file = await createActiveFile(h, '90000', PLAN);
    for (const [, actor] of branchStaff) {
      await expectRefused(actor, 'CANCEL_FILE', () => cancel(actor, file.fileId));
    }
    expect((await h.prisma.receivableFile.findUniqueOrThrow({ where: { id: file.fileId } })).status).toBe('ACTIVE');

    for (const [role, actor] of finance) {
      const active = await createActiveFile(h, '90000', PLAN);
      const res = await cancel(actor, active.fileId);
      expect(res.status, `${role}: ${JSON.stringify(res.body)}`).toBe(200);
      expect(res.body).toMatchObject({ status: 'CANCELLED', fromStatus: 'ACTIVE' });
    }
    await expectBooksBalance(h);
  });
});

describe('MANAGE_PLAN vs REPLACE_PLAN — first plan or replacement', () => {
  const createPlan = (actor: Actor, fileId: string) => h.call(actor, 'POST', `/files/${fileId}/plans`, PLAN);
  const activate = (actor: Actor, fileId: string, planId: string) => h.call(actor, 'POST', `/files/${fileId}/plans/${planId}/activate`, {});

  it('branch staff create and activate a file’s first plan (several drafts before activation are all "first")', async () => {
    for (const [role, actor] of branchStaff) {
      const fileId = await createDraftFile(h, '90000');
      const first = await createPlan(actor, fileId);
      const second = await createPlan(actor, fileId);
      expect(first.status, `${role}: ${JSON.stringify(first.body)}`).toBe(201);
      expect(second.status, role).toBe(201);
      const activated = await activate(actor, fileId, second.body['id'] as string);
      expect(activated.status, `${role}: ${JSON.stringify(activated.body)}`).toBe(200);
    }
    await expectBooksBalance(h);
  });

  it('a plan for a file that already has an active plan: branch staff are refused on role, before any domain rule', async () => {
    // Two drafts, one activated: the other is left over as a DRAFT.
    const fileId = await createDraftFile(h, '90000');
    const activePlanId = (await createPlan(h.agent, fileId)).body['id'] as string;
    const leftoverId = (await createPlan(h.agent, fileId)).body['id'] as string;
    expect((await activate(h.agent, fileId, activePlanId)).status).toBe(200);

    for (const [, actor] of branchStaff) {
      await expectRefused(actor, 'REPLACE_PLAN', () => createPlan(actor, fileId));
      await expectRefused(actor, 'REPLACE_PLAN', () => activate(actor, fileId, leftoverId));
      await expectRefused(actor, 'REPLACE_PLAN', () => activate(actor, fileId, activePlanId));
    }
    expect(await h.prisma.installmentPlan.count({ where: { fileId } })).toBe(2);
    expect((await h.prisma.installmentPlan.findUniqueOrThrow({ where: { id: leftoverId } })).status).toBe('DRAFT');
  });

  it('accounting and the GM pass the role check and meet the domain rules unchanged (replacing an active plan is Phase 2 restructuring)', async () => {
    const file = await createActiveFile(h, '90000', PLAN);
    for (const [role, actor] of finance) {
      const created = await createPlan(actor, file.fileId);
      expect(created.status, role).toBe(422);
      expect(created.body.error?.code).toBe('FILE_NOT_DRAFT');
      const reactivated = await activate(actor, file.fileId, file.planId);
      expect(reactivated.status, role).toBe(422);
      expect(reactivated.body.error?.code).not.toBe('ROLE_NOT_ELIGIBLE');
    }
    expect(await h.prisma.installmentPlan.count({ where: { fileId: file.fileId, status: 'ACTIVE' } })).toBe(1);
  });

  it('a file whose activated plan was cancelled with it counts as replaced, not first', async () => {
    const file = await createActiveFile(h, '90000', PLAN);
    expect((await h.call(h.accounting, 'POST', `/files/${file.fileId}/cancel`, { reason: 'Yanlış müşteriye açılmış dosya' })).status).toBe(200);
    for (const [, actor] of branchStaff) {
      await expectRefused(actor, 'REPLACE_PLAN', () => createPlan(actor, file.fileId));
    }
  });
});

describe('customer edits — contact details vs identity (EDIT_CUSTOMER_IDENTITY)', () => {
  const ADDRESS = 'Atatürk Cad. No:1 Kadıköy / İstanbul';
  let seq = 0;
  const register = async (): Promise<{ id: string; body: Record<string, unknown> }> => {
    const body = {
      customerNo: `${h.tag}-K${++seq}`,
      type: 'INDIVIDUAL',
      fullName: `${h.tag} Hasta ${seq}`,
      phone: uniqueTestPhone(),
      nationalId: uniqueTestTckn(),
      passportNo: `P${seq}${Date.now() % 100000}`,
      address: ADDRESS,
      branchId: h.branch.id,
    };
    const res = await h.call(h.agent, 'POST', '/customers', body);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return { id: res.body['id'] as string, body };
  };
  const patch = (actor: Actor, id: string, body: Record<string, unknown>) => h.call(actor, 'PATCH', `/customers/${id}`, body);

  it('branch staff create customers and edit contact details: phone, alt phone, email, address, notes, communication preferences', async () => {
    for (const [role, actor] of branchStaff) {
      const { id } = await register();
      const contact = {
        phone: uniqueTestPhone(),
        phoneAlt: uniqueTestPhone(),
        email: `hasta-${seq}@example.com`,
        address: 'Bağdat Cad. No:5 Maltepe / İstanbul',
        notes: 'Akşam aranmak istiyor',
        preferredLanguage: 'EN',
        channelPreference: 'EMAIL',
        communicationConsent: true,
      };
      const res = await patch(actor, id, contact);
      expect(res.status, `${role}: ${JSON.stringify(res.body)}`).toBe(200);
      expect(await h.prisma.customer.findUniqueOrThrow({ where: { id } })).toMatchObject({
        phone: contact.phone,
        email: contact.email,
        address: contact.address,
        preferredLanguage: 'EN',
        channelPreference: 'EMAIL',
        communicationConsent: true,
      });
    }
  });

  it('an edit form that sends the unchanged identity fields back is not an identity change', async () => {
    const { id, body } = await register();
    for (const [role, actor] of branchStaff) {
      const res = await patch(actor, id, {
        type: body['type'],
        fullName: body['fullName'],
        nationalId: body['nationalId'],
        passportNo: body['passportNo'],
        phone: uniqueTestPhone(),
      });
      expect(res.status, `${role}: ${JSON.stringify(res.body)}`).toBe(200);
    }
  });

  it.each([
    ['fullName', () => ({ fullName: 'Başka Bir Ad' })],
    ['nationalId', () => ({ nationalId: uniqueTestTckn() })],
    ['passportNo', () => ({ passportNo: 'NEWPASS123' })],
    ['taxNo', () => ({ taxNo: uniqueTestVkn() })],
    ['type', () => ({ type: 'COMPANY', taxNo: uniqueTestVkn() })],
  ] as const)('%s: branch staff are refused and nothing is written; accounting and the GM change it', async (_field, change) => {
    const { id } = await register();
    const before = await h.prisma.customer.findUniqueOrThrow({ where: { id } });
    for (const [, actor] of branchStaff) {
      // Bundled with a contact change: the whole PATCH is refused, not half-applied.
      await expectRefused(actor, 'EDIT_CUSTOMER_IDENTITY', () => patch(actor, id, { ...change(), phone: uniqueTestPhone() }));
    }
    expect(await h.prisma.customer.findUniqueOrThrow({ where: { id } })).toEqual(before);

    for (const [role, actor] of finance) {
      const res = await patch(actor, id, change());
      expect(res.status, `${role}: ${JSON.stringify(res.body)}`).toBe(200);
    }
    const after = await h.prisma.customer.findUniqueOrThrow({ where: { id } });
    expect(after).not.toEqual(before);
    expect(await h.prisma.auditLog.count({ where: { action: 'customer.update', entityId: id, userId: h.gm.id } })).toBe(1);
  });
});
