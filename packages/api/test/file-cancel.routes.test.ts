import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createActiveFile, createDraftFile, day, expectBooksBalance, post, readLedger, setupHarness, today, type Harness } from './support/moneyHarness.js';

// POST /files/:id/cancel — a file opened by mistake (fileLifecycle.service).
let h: Harness;

beforeAll(async () => {
  h = await setupHarness('FCANCEL');
  // Cancelling files is ACCOUNTING / GENERAL_MANAGER only (CANCEL_FILE); the
  // accountant of this suite also holds FILE_CLOSE, needed for an ACTIVE
  // file. The branch manager holds a FILE_CLOSE grant from before the
  // client's 2026-10-29 decision — it must have no effect.
  await h.prisma.userPermission.create({ data: { userId: h.accounting.id, permission: 'FILE_CLOSE', grantedBy: h.accounting.id } });
  await h.prisma.userPermission.create({ data: { userId: h.manager.id, permission: 'FILE_CLOSE', grantedBy: h.manager.id } });
}, 60_000);

beforeEach(async () => {
  await h.freshCustomer();
});

const extraUsers: string[] = [];
const extraBranches: string[] = [];

afterAll(async () => {
  await h.prisma.userPermission.deleteMany({ where: { userId: { in: [h.manager.id, h.accounting.id] }, permission: 'FILE_CLOSE' } });
  // Rows the harness does not know about: CRM rows on this suite's files,
  // and the outsiders of the scope test.
  await h.prisma.paymentPromise.deleteMany({ where: { customer: { branchId: h.branch.id } } });
  const fileIds = (await h.prisma.receivableFile.findMany({ where: { branchId: h.branch.id }, select: { id: true } })).map((f) => f.id);
  await h.prisma.collectionTask.deleteMany({ where: { fileId: { in: fileIds } } });
  await h.prisma.session.deleteMany({ where: { userId: { in: extraUsers } } });
  await h.prisma.user.deleteMany({ where: { id: { in: extraUsers } } });
  await h.prisma.branch.deleteMany({ where: { id: { in: extraBranches } } });
  await h.close();
}, 60_000);

const REASON = 'Yanlış müşteriye açılmış dosya';
const cancel = (actor: Harness['agent'], fileId: string, reason = REASON, key?: string) =>
  h.call(actor, 'POST', `/files/${fileId}/cancel`, { reason }, key);
const plan = { planType: 'EQUAL' as const, count: 3, intervalType: 'MONTHLY' as const, firstDueDate: day(10) };

describe('a DRAFT file', () => {
  it('branch staff may not cancel it — CANCEL_FILE is ACCOUNTING / GENERAL_MANAGER — and each denial is recorded', async () => {
    const fileId = await createDraftFile(h, '90000');
    for (const actor of [h.agent, h.manager]) {
      const before = await h.prisma.auditLog.count({ where: { userId: actor.id, action: 'authz.permission_denied', entityId: 'CANCEL_FILE' } });
      const res = await cancel(actor, fileId);
      expect(res.status).toBe(403);
      expect(res.body.error?.code).toBe('ROLE_NOT_ELIGIBLE');
      expect(await h.prisma.auditLog.count({ where: { userId: actor.id, action: 'authz.permission_denied', entityId: 'CANCEL_FILE' } })).toBe(before + 1);
    }
    expect(await h.prisma.receivableFile.findUniqueOrThrow({ where: { id: fileId } })).toMatchObject({ status: 'DRAFT' });
  });

  it('accounting cancels it without any grant; nothing touches the ledger; the reason is audited', async () => {
    await h.prisma.userPermission.deleteMany({ where: { userId: h.accounting.id, permission: 'FILE_CLOSE' } });
    const fileId = await createDraftFile(h, '90000');
    const res = await cancel(h.accounting, fileId);
    await h.prisma.userPermission.create({ data: { userId: h.accounting.id, permission: 'FILE_CLOSE', grantedBy: h.accounting.id } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ status: 'CANCELLED', fromStatus: 'DRAFT' });
    expect(await h.prisma.receivableFile.findUniqueOrThrow({ where: { id: fileId } })).toMatchObject({ status: 'CANCELLED' });
    expect(await readLedger(h, { fileId })).toEqual([]);
    const audit = await h.prisma.auditLog.findFirstOrThrow({ where: { action: 'file.cancel', entityId: fileId } });
    expect(audit.note).toBe(REASON);
  });

  it('a reason is required', async () => {
    const fileId = await createDraftFile(h, '90000');
    expect((await cancel(h.accounting, fileId, 'kısa')).status).toBe(400);
  });
});

describe('an ACTIVE file', () => {
  it('an agent, and a branch manager even holding FILE_CLOSE, may not cancel it; the denials are recorded', async () => {
    const file = await createActiveFile(h, '90000', plan);
    for (const actor of [h.agent, h.manager]) {
      const res = await cancel(actor, file.fileId);
      expect(res.status).toBe(403);
      expect(res.body.error?.code).toBe('ROLE_NOT_ELIGIBLE');
      expect(await h.prisma.auditLog.count({ where: { userId: actor.id, action: 'authz.permission_denied', entityId: 'CANCEL_FILE' } })).toBeGreaterThan(0);
    }
    expect(await h.prisma.receivableFile.findUniqueOrThrow({ where: { id: file.fileId } })).toMatchObject({ status: 'ACTIVE' });
  });

  it('accounting without FILE_CLOSE may not cancel it — the grant is needed — and the denial is recorded', async () => {
    await h.prisma.userPermission.deleteMany({ where: { userId: h.accounting.id, permission: 'FILE_CLOSE' } });
    try {
      const file = await createActiveFile(h, '90000', plan);
      const res = await cancel(h.accounting, file.fileId);
      expect(res.status).toBe(403);
      expect(res.body.error?.code).toBe('PERMISSION_MISSING');
      expect(await h.prisma.receivableFile.findUniqueOrThrow({ where: { id: file.fileId } })).toMatchObject({ status: 'ACTIVE' });
      expect(await h.prisma.auditLog.count({ where: { userId: h.accounting.id, entityId: 'CLOSE_FILE' } })).toBeGreaterThan(0);
    } finally {
      await h.prisma.userPermission.create({ data: { userId: h.accounting.id, permission: 'FILE_CLOSE', grantedBy: h.accounting.id } });
    }
  });

  it('accounting with FILE_CLOSE cancels it: the debt is reversed (appended), plan, installments, promises and tasks close with it', async () => {
    const file = await createActiveFile(h, '90000', plan);
    const promise = await h.call(h.agent, 'POST', '/promises', {
      customerId: h.customer.id, fileId: file.fileId, interviewAt: today(), promisedAt: day(5), amount: '30000', currency: 'TRY', channel: 'PHONE',
    });
    expect(promise.status, JSON.stringify(promise.body)).toBe(201);
    const task = await h.call(h.agent, 'POST', '/tasks', { customerId: h.customer.id, fileId: file.fileId, type: 'OVERDUE_CALL', dueDate: day(1), ownerId: h.agent.id });
    expect(task.status, JSON.stringify(task.body)).toBe(201);

    const res = await cancel(h.accounting, file.fileId);
    expect(res.status, JSON.stringify(res.body)).toBe(200);

    const ledger = await readLedger(h, { fileId: file.fileId });
    const debt = ledger.find((e) => e.entryType === 'DEBT');
    const reversal = ledger.find((e) => e.entryType === 'REVERSAL');
    expect(debt).toMatchObject({ debit: '90000' });
    expect(reversal).toMatchObject({ credit: '90000' });
    expect(ledger).toHaveLength(2); // nothing deleted, one entry appended

    expect(await h.prisma.installmentPlan.findUniqueOrThrow({ where: { id: file.planId } })).toMatchObject({ status: 'CANCELLED' });
    expect(new Set((await h.prisma.installment.findMany({ where: { planId: file.planId } })).map((i) => i.status))).toEqual(new Set(['CANCELLED']));
    expect(await h.prisma.paymentPromise.findUniqueOrThrow({ where: { id: promise.body['id'] as string } })).toMatchObject({ status: 'CANCELLED' });
    expect(await h.prisma.collectionTask.findUniqueOrThrow({ where: { id: task.body['id'] as string } })).toMatchObject({ status: 'CANCELLED' });
    await expectBooksBalance(h);

    // A cancelled file takes no money.
    expect((await post(h, h.agent, file.fileId, { amount: '30000' })).body.error?.code).toBe('FILE_NOT_ACTIVE');
  });

  it('refuses while a live collection exists (money received never disappears this way), allows it once that is cancelled', async () => {
    const file = await createActiveFile(h, '90000', plan);
    const paid = await post(h, h.agent, file.fileId, { amount: '30000' });
    expect(paid.status).toBe(201);
    expect((await cancel(h.accounting, file.fileId)).body.error?.code).toBe('FILE_HAS_COLLECTIONS');

    const undo = await h.call(h.accounting, 'POST', `/collections/${paid.body['id'] as string}/cancel`, { reason: 'Yanlış dosyaya girildi' });
    expect(undo.status, JSON.stringify(undo.body)).toBe(200);
    expect((await cancel(h.accounting, file.fileId)).status).toBe(200);
    await expectBooksBalance(h);
  });

  it('a down payment is a live collection, so such a file cannot be cancelled this way', async () => {
    const file = await createActiveFile(h, '90000', plan, '15000');
    expect((await cancel(h.accounting, file.fileId)).body.error?.code).toBe('FILE_HAS_COLLECTIONS');
  });
});

describe('safety', () => {
  it('is idempotent under retry, and a second, different cancel is refused', async () => {
    const fileId = await createDraftFile(h, '90000');
    const key = `${h.tag}-${randomUUID()}`;
    const first = await cancel(h.accounting, fileId, REASON, key);
    const replay = await cancel(h.accounting, fileId, REASON, key);
    expect([first.status, replay.status]).toEqual([200, 200]);
    expect(await h.prisma.auditLog.count({ where: { action: 'file.cancel', entityId: fileId } })).toBe(1);
    expect((await cancel(h.accounting, fileId)).body.error?.code).toBe('FILE_NOT_CANCELLABLE');
  });

  it('a cancel racing a payment: exactly one of them wins, the books stay whole', async () => {
    for (let round = 0; round < 3; round++) {
      await h.freshCustomer();
      const file = await createActiveFile(h, '90000', plan);
      const [c, p] = await Promise.all([cancel(h.accounting, file.fileId), post(h, h.agent, file.fileId, { amount: '30000' })]);
      const outcome = `cancel ${c.status} ${JSON.stringify(c.body.error)} / post ${p.status} ${JSON.stringify(p.body.error)}`;
      // Exactly one wins, and the loser fails cleanly for the right reason.
      if (c.status === 200) {
        expect(p.body.error?.code, outcome).toBe('FILE_NOT_ACTIVE');
      } else {
        expect(p.status, outcome).toBe(201);
        expect(c.body.error?.code, outcome).toBe('FILE_HAS_COLLECTIONS');
      }
      await expectBooksBalance(h);
    }
  });

  it('SYSTEM_ADMIN and staff of another branch cannot cancel it', async () => {
    const fileId = await createDraftFile(h, '90000');
    const { signAccessToken } = await import('../src/security/jwt.js');
    const other = await h.prisma.branch.create({ data: { code: `${h.tag}-X`, name: `${h.tag} X` } });
    extraBranches.push(other.id);
    const mk = async (role: 'COLLECTION_AGENT' | 'SYSTEM_ADMIN', branchId: string | null) => {
      const user = await h.prisma.user.create({ data: { email: `${h.tag.toLowerCase()}-${role.toLowerCase()}-${randomUUID().slice(0, 6)}@example.com`, passwordHash: 'x', fullName: role, role, branchId } });
      extraUsers.push(user.id);
      const session = await h.prisma.session.create({ data: { userId: user.id, refreshTokenHash: randomUUID(), familyId: randomUUID(), expiresAt: new Date(Date.now() + 3_600_000) } });
      return { id: user.id, sessionId: session.id, token: await signAccessToken({ sub: user.id, role, branchId, sessionId: session.id }) };
    };
    const foreign = await mk('COLLECTION_AGENT', other.id);
    const admin = await mk('SYSTEM_ADMIN', null);
    expect([403, 404]).toContain((await cancel(foreign, fileId)).status);
    expect((await cancel(admin, fileId)).status).toBe(403);
    expect(await h.prisma.receivableFile.findUniqueOrThrow({ where: { id: fileId } })).toMatchObject({ status: 'DRAFT' });
  });
});
