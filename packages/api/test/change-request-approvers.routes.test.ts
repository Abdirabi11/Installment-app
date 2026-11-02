import { NO_APPROVER_AVAILABLE_MESSAGE, type ChangeRequestApproverAvailabilityDto } from '@alacak-takip/shared';
import type { Permission } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createActiveFile, day, setupHarness, type Actor, type ActiveFile, type Harness } from './support/moneyHarness.js';

// ══════════ Part E — a request must have someone to approve it (§34) ══════════
// §34: the Genel Yönetici approves. When the requester lacks the approve
// grant and no other active user could approve that kind for this file
// (role eligible + live grant + §13.1 scope, the requester excluded), a
// request that needs approval is refused: 409 NO_APPROVER_AVAILABLE, nothing
// written. GET /files/:id/change-requests/approvers tells the dialog up
// front. A request that needs no approval (the requester approves it, or a
// vade move within the free days) is never blocked.

let h: Harness;
let acct: Actor; // ACCOUNTING, may request all three kinds
let file: ActiveFile;
let settingBefore: unknown;

const PLAN = { planType: 'EQUAL' as const, count: 3, intervalType: 'MONTHLY' as const, firstDueDate: day(10) };
const APPROVE_GRANTS: Permission[] = ['DUE_DATE_CHANGE_APPROVE', 'DEBT_REDUCE_APPROVE', 'DEBT_WRITE_OFF_APPROVE'];

const reduction = () => ({ kind: 'DEBT_REDUCTION', basePlanId: file.planId, payload: { amountKurus: '1000', distribution: 'BACKWARD' }, reason: 'Hasta indirim talep etti, onaya sunuldu' });
const vade = (days: number) => ({
  kind: 'DUE_DATE_CHANGE',
  basePlanId: file.planId,
  payload: { changes: [{ installmentId: file.installments[0]?.id, newDueDate: day(10 + days) }] },
  reason: 'Hasta maaş gününe göre erteleme istedi',
});

const availability = async (actor: Actor): Promise<ChangeRequestApproverAvailabilityDto['kinds']> => {
  const res = await h.call(actor, 'GET', `/files/${file.fileId}/change-requests/approvers`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return (res.body as unknown as ChangeRequestApproverAvailabilityDto).kinds;
};

// Active users outside this suite who hold an approve grant would make every
// "nobody can approve" assertion false; the test DB should have none.
const foreignApprovers = () =>
  h.prisma.user.count({
    where: {
      isActive: true,
      id: { notIn: [h.agent.id, h.manager.id, h.accounting.id, h.gm.id, acct.id] },
      permissions: { some: { permission: { in: APPROVE_GRANTS }, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] } },
      OR: [{ role: 'GENERAL_MANAGER' }, { role: 'BRANCH_MANAGER', branchId: h.branch.id }],
    },
  });

beforeAll(async () => {
  h = await setupHarness('NOAPPR');
  acct = await h.makeUser('ACCOUNTING', 'acct-req', ['DUE_DATE_CHANGE', 'DEBT_REDUCE', 'DEBT_WRITE_OFF'], 'none');
  settingBefore = (await h.prisma.systemSetting.findUnique({ where: { key: 'DUE_DATE_CHANGE_FREE_DAYS' } }))?.value;
}, 60_000);

afterAll(async () => {
  if (settingBefore === undefined) await h.prisma.systemSetting.deleteMany({ where: { key: 'DUE_DATE_CHANGE_FREE_DAYS' } });
  else await h.prisma.systemSetting.update({ where: { key: 'DUE_DATE_CHANGE_FREE_DAYS' }, data: { value: settingBefore as number } });
  await h.close();
}, 60_000);

beforeEach(async () => {
  // Every test starts with no approver anywhere in this suite, a fresh file.
  await h.prisma.userPermission.deleteMany({ where: { userId: { in: [h.agent.id, h.manager.id, h.accounting.id, h.gm.id] }, permission: { in: APPROVE_GRANTS } } });
  await h.prisma.user.update({ where: { id: h.gm.id }, data: { isActive: true } });
  await h.freshCustomer();
  file = await createActiveFile(h, '90000', PLAN);
  expect(await foreignApprovers(), 'test database has leftover approvers from another run').toBe(0);
});

describe('no approver anywhere', () => {
  it('the approvers endpoint says so, per kind', async () => {
    expect(await availability(acct)).toEqual([
      { kind: 'DUE_DATE_CHANGE', requesterIsApprover: false, approverAvailable: false },
      { kind: 'DEBT_REDUCTION', requesterIsApprover: false, approverAvailable: false },
      { kind: 'DEBT_WRITE_OFF', requesterIsApprover: false, approverAvailable: false },
    ]);
  });

  it('filing is refused: 409 NO_APPROVER_AVAILABLE with the Turkish message, nothing written', async () => {
    const res = await h.call(acct, 'POST', `/files/${file.fileId}/change-requests`, reduction());
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.error).toMatchObject({ code: 'NO_APPROVER_AVAILABLE', message: NO_APPROVER_AVAILABLE_MESSAGE });
    expect(await h.prisma.changeRequest.count({ where: { fileId: file.fileId } })).toBe(0);
    expect(await h.prisma.installmentPlan.count({ where: { fileId: file.fileId } })).toBe(1);
  });

  it('an inactive GM, or one whose grant has expired, does not count', async () => {
    await h.prisma.userPermission.create({ data: { userId: h.gm.id, permission: 'DEBT_REDUCE_APPROVE', grantedBy: h.gm.id, expiresAt: new Date(Date.now() - 60_000) } });
    expect((await availability(acct)).find((k) => k.kind === 'DEBT_REDUCTION')?.approverAvailable).toBe(false);
    await h.prisma.userPermission.deleteMany({ where: { userId: h.gm.id, permission: 'DEBT_REDUCE_APPROVE' } });
    await h.prisma.userPermission.create({ data: { userId: h.gm.id, permission: 'DEBT_REDUCE_APPROVE', grantedBy: h.gm.id } });
    await h.prisma.user.update({ where: { id: h.gm.id }, data: { isActive: false } });
    expect((await availability(acct)).find((k) => k.kind === 'DEBT_REDUCTION')?.approverAvailable).toBe(false);
    expect((await h.call(acct, 'POST', `/files/${file.fileId}/change-requests`, reduction())).status).toBe(409);
  });

  it('a vade move within the free days needs no approver and still applies', async () => {
    await h.prisma.systemSetting.upsert({ where: { key: 'DUE_DATE_CHANGE_FREE_DAYS' }, create: { key: 'DUE_DATE_CHANGE_FREE_DAYS', value: 7 }, update: { value: 7 } });
    try {
      const res = await h.call(acct, 'POST', `/files/${file.fileId}/change-requests`, vade(3));
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect((res.body['request'] as { status: string }).status).toBe('APPROVED');
    } finally {
      await h.prisma.systemSetting.update({ where: { key: 'DUE_DATE_CHANGE_FREE_DAYS' }, data: { value: 0 } });
    }
  });
});

describe('with an approver', () => {
  it('a GM holding the approve grant: available, and the request is filed and waits for them', async () => {
    await h.prisma.userPermission.create({ data: { userId: h.gm.id, permission: 'DEBT_REDUCE_APPROVE', grantedBy: h.gm.id } });
    const kinds = await availability(acct);
    expect(kinds.find((k) => k.kind === 'DEBT_REDUCTION')).toEqual({ kind: 'DEBT_REDUCTION', requesterIsApprover: false, approverAvailable: true });
    expect(kinds.find((k) => k.kind === 'DEBT_WRITE_OFF')?.approverAvailable).toBe(false);

    const res = await h.call(acct, 'POST', `/files/${file.fileId}/change-requests`, reduction());
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect((res.body['request'] as { status: string }).status).toBe('PENDING');
    expect(await h.prisma.staffNotification.count({ where: { userId: h.gm.id, type: 'CHANGE_REQUEST_PENDING' } })).toBeGreaterThanOrEqual(1);
  });

  it('vade: only a branch manager of THIS file’s branch counts', async () => {
    const elsewhere = await h.makeUser('BRANCH_MANAGER', 'bm-elsewhere', ['DUE_DATE_CHANGE_APPROVE'], 'other');
    expect((await availability(acct)).find((k) => k.kind === 'DUE_DATE_CHANGE')?.approverAvailable).toBe(false);
    await h.prisma.userPermission.deleteMany({ where: { userId: elsewhere.id } });

    await h.prisma.userPermission.create({ data: { userId: h.manager.id, permission: 'DUE_DATE_CHANGE_APPROVE', grantedBy: h.gm.id } });
    expect((await availability(acct)).find((k) => k.kind === 'DUE_DATE_CHANGE')?.approverAvailable).toBe(true);
    const res = await h.call(acct, 'POST', `/files/${file.fileId}/change-requests`, vade(30));
    expect(res.status, JSON.stringify(res.body)).toBe(201);
  });

  it('the requester who approves it themselves is never blocked (applied at once)', async () => {
    await h.prisma.userPermission.createMany({
      data: [
        { userId: h.gm.id, permission: 'DEBT_REDUCE', grantedBy: h.gm.id },
        { userId: h.gm.id, permission: 'DEBT_REDUCE_APPROVE', grantedBy: h.gm.id },
      ],
      skipDuplicates: true,
    });
    expect((await availability(h.gm)).find((k) => k.kind === 'DEBT_REDUCTION')).toEqual({ kind: 'DEBT_REDUCTION', requesterIsApprover: true, approverAvailable: true });
    const res = await h.call(h.gm, 'POST', `/files/${file.fileId}/change-requests`, reduction());
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect((res.body['request'] as { status: string }).status).toBe('APPROVED');
  });
});

describe('who may ask', () => {
  it('a user with no request grant is refused (403), and only the kinds one may request are listed', async () => {
    expect((await h.call(h.agent, 'GET', `/files/${file.fileId}/change-requests/approvers`)).status).toBe(403);
    const onlyVade = await h.makeUser('ACCOUNTING', 'acct-vade', ['DUE_DATE_CHANGE'], 'none');
    expect((await availability(onlyVade)).map((k) => k.kind)).toEqual(['DUE_DATE_CHANGE']);
  });
});
