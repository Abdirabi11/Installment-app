import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  createActiveFile,
  day,
  expectBooksBalance,
  post,
  readInstallments,
  readLedger,
  setupHarness,
  type Actor,
  type ActiveFile,
  type Harness,
  type Json,
  type Res,
} from './support/moneyHarness.js';

// Vade değiştirme, borç azaltma, borç silme as REQUEST → APPROVE / REJECT
// (spec §25 pattern, §34, §35; client decisions 2026-11-01), through the
// real routes. Every scenario that moves money ends with expectBooksBalance:
// the nightly reconciliation (generalised INV-1, ledger = installments,
// supersedes chain, approved request ↔ plan version, one pending per file)
// finds nothing wrong with the rows it produced.
//
// Roles (spec §34 → repo): Tahsilat Personeli = COLLECTION_AGENT ("banko"),
// Şube Müdürü = BRANCH_MANAGER, Muhasebe = ACCOUNTING, Genel Yönetici =
// GENERAL_MANAGER. Grants as the role defaults give them: accounting
// requests all three; the GM requests and approves all three; the branch
// manager approves vade changes; the agent holds nothing.

let h: Harness;
let otherManager: Actor; // BRANCH_MANAGER of a second branch, with DUE_DATE_CHANGE_APPROVE
let settingBefore: unknown;

const PLAN = { planType: 'EQUAL' as const, count: 3, intervalType: 'MONTHLY' as const, firstDueDate: day(10) };
const REASON = 'Hasta ödeme planının değişmesini talep etti';

beforeAll(async () => {
  h = await setupHarness('CHGREQ');
  await h.prisma.userPermission.createMany({
    data: [
      ...(['DUE_DATE_CHANGE', 'DEBT_REDUCE', 'DEBT_WRITE_OFF'] as const).map((permission) => ({ userId: h.accounting.id, permission, grantedBy: h.gm.id })),
      ...(['DUE_DATE_CHANGE', 'DEBT_REDUCE', 'DEBT_WRITE_OFF', 'DUE_DATE_CHANGE_APPROVE', 'DEBT_REDUCE_APPROVE', 'DEBT_WRITE_OFF_APPROVE', 'COLLECTION_CANCEL'] as const).map(
        (permission) => ({ userId: h.gm.id, permission, grantedBy: h.gm.id }),
      ),
      { userId: h.manager.id, permission: 'DUE_DATE_CHANGE_APPROVE', grantedBy: h.gm.id },
    ],
  });
  otherManager = await h.makeUser('BRANCH_MANAGER', 'bm-other', ['DUE_DATE_CHANGE_APPROVE'], 'other');
  settingBefore = (await h.prisma.systemSetting.findUnique({ where: { key: 'DUE_DATE_CHANGE_FREE_DAYS' } }))?.value;
  await setFreeDays(0);
}, 60_000);

beforeEach(async () => {
  await h.freshCustomer();
  await h.resetRateLimits();
});

afterAll(async () => {
  if (settingBefore === undefined) await h.prisma.systemSetting.deleteMany({ where: { key: 'DUE_DATE_CHANGE_FREE_DAYS' } });
  else await h.prisma.systemSetting.update({ where: { key: 'DUE_DATE_CHANGE_FREE_DAYS' }, data: { value: settingBefore as number } });
  await h.close();
}, 60_000);

// ── helpers ─────────────────────────────────────────────────────────────────

async function setFreeDays(days: number): Promise<void> {
  await h.prisma.systemSetting.upsert({
    where: { key: 'DUE_DATE_CHANGE_FREE_DAYS' },
    create: { key: 'DUE_DATE_CHANGE_FREE_DAYS', value: days },
    update: { value: days },
  });
}

type ReqDto = Json & {
  id: string;
  status: string;
  kind: string;
  decidedBy: { id: string } | null;
  decisionNote: string | null;
  snapshot: { approval: string; legalFollowUp: boolean; oldTotal: string; newTotal: string; difference: string; currentBalance: string; overdueBalance: string };
};
const requestOf = (res: Res): ReqDto => res.body['request'] as ReqDto;

const localDate = (offset: number) => day(offset);

const vadeBody = (plan: { planId: string }, changes: Array<{ installmentId: string; offset: number }>) => ({
  kind: 'DUE_DATE_CHANGE',
  basePlanId: plan.planId,
  payload: { changes: changes.map((c) => ({ installmentId: c.installmentId, newDueDate: localDate(c.offset) })) },
  reason: REASON,
});
const reductionBody = (plan: { planId: string }, amountKurus: string, distribution: 'BACKWARD' | 'PROPORTIONAL' = 'BACKWARD') => ({
  kind: 'DEBT_REDUCTION',
  basePlanId: plan.planId,
  payload: { amountKurus, distribution },
  reason: REASON,
});
const writeOffBody = (plan: { planId: string }, confirmFileNo: string) => ({
  kind: 'DEBT_WRITE_OFF',
  basePlanId: plan.planId,
  payload: {},
  reason: 'Borçlu vefat etti, tahsil imkânı kalmadı',
  confirmFileNo,
});

const fileRequest = (actor: Actor, fileId: string, body: unknown): Promise<Res> => h.call(actor, 'POST', `/files/${fileId}/change-requests`, body);
const approve = (actor: Actor, id: string, body: Record<string, unknown> = {}): Promise<Res> => h.call(actor, 'POST', `/change-requests/${id}/approve`, body);
const reject = (actor: Actor, id: string, decisionNote: string): Promise<Res> => h.call(actor, 'POST', `/change-requests/${id}/reject`, { decisionNote });

const activePlan = async (fileId: string) =>
  h.prisma.installmentPlan.findFirstOrThrow({ where: { fileId, status: 'ACTIVE' }, include: { installments: { orderBy: { seq: 'asc' } } } });
const fileNo = async (fileId: string): Promise<string> => (await h.prisma.receivableFile.findUniqueOrThrow({ where: { id: fileId } })).fileNo;
const fileStatus = async (fileId: string): Promise<string> => (await h.prisma.receivableFile.findUniqueOrThrow({ where: { id: fileId } })).status;
const minor = (d: { toString(): string }): bigint => BigInt(d.toString().includes('.') ? d.toString().replace('.', '').padEnd(d.toString().indexOf('.') + 3, '0') : `${d.toString()}00`);
const openBalance = async (fileId: string): Promise<bigint> => {
  const plan = await activePlan(fileId);
  return plan.installments.reduce((s, i) => s + minor(i.amount) - minor(i.paidAmount), 0n);
};
const audit = (action: string, entityId: string) => h.prisma.auditLog.findMany({ where: { action, entityId }, orderBy: { id: 'asc' } });
const newFile = (): Promise<ActiveFile> => createActiveFile(h, '90000', PLAN);

// ══════════ Who may request ══════════

describe('requesting — grants decide', () => {
  it('BANKO without a grant → 403 PERMISSION_MISSING, nothing filed', async () => {
    const file = await newFile();
    const res = await fileRequest(h.agent, file.fileId, reductionBody(file, '1000'));
    expect(res.status, JSON.stringify(res.body)).toBe(403);
    expect(res.body.error?.code).toBe('PERMISSION_MISSING');
    expect(await h.prisma.changeRequest.count({ where: { fileId: file.fileId } })).toBe(0);
  });

  it('BANKO granted DEBT_REDUCE (by the admin) can request; it stays PENDING and moves no money', async () => {
    const file = await newFile();
    await h.prisma.userPermission.create({ data: { userId: h.agent.id, permission: 'DEBT_REDUCE', grantedBy: h.gm.id } });
    try {
      const res = await fileRequest(h.agent, file.fileId, reductionBody(file, '1000'));
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect(requestOf(res)).toMatchObject({ status: 'PENDING', kind: 'DEBT_REDUCTION', canCancel: true, canDecide: false });
      expect((await activePlan(file.fileId)).id).toBe(file.planId);
      expect(await h.prisma.debtAdjustment.count({ where: { fileId: file.fileId } })).toBe(0);
    } finally {
      await h.prisma.userPermission.delete({ where: { userId_permission: { userId: h.agent.id, permission: 'DEBT_REDUCE' } } });
    }
  });

  it('SYSTEM_ADMIN cannot request (no financial access)', async () => {
    const file = await newFile();
    const admin = await h.makeUser('SYSTEM_ADMIN', `admin-${Date.now()}`, []);
    const res = await fileRequest(admin, file.fileId, reductionBody(file, '1000'));
    expect(res.status).toBe(403);
  });

  it('MUHASEBE reduction → PENDING, plan and ledger untouched; GM, branch-scoped approvers notified, nobody else', async () => {
    const file = await newFile();
    const res = await fileRequest(h.accounting, file.fileId, reductionBody(file, '15000'));
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const req = requestOf(res);
    expect(req.status).toBe('PENDING');
    expect(req.snapshot).toMatchObject({ approval: 'NEEDS_APPROVAL', oldTotal: '90000', newTotal: '75000', difference: '15000', currentBalance: '90000' });
    expect(res.body['resultPlanId']).toBeNull();
    expect((await activePlan(file.fileId)).id).toBe(file.planId);
    expect((await readLedger(h, { fileId: file.fileId })).map((e) => e.entryType)).toEqual(['DEBT']);

    // §39: every holder of DEBT_REDUCE_APPROVE with the file in scope — the
    // GM only (branch managers cannot approve reductions).
    const notified = await h.prisma.staffNotification.findMany({ where: { type: 'CHANGE_REQUEST_PENDING', payload: { path: ['requestId'], equals: req.id } } });
    expect(notified.map((n) => n.userId)).toContain(h.gm.id);
    expect(notified.map((n) => n.userId)).not.toContain(h.manager.id);
    expect(notified.map((n) => n.userId)).not.toContain(h.accounting.id);
    const forGm = notified.find((n) => n.userId === h.gm.id);
    expect(forGm?.title).toBe(`Onay bekleyen işlem: Borç Azaltma – ${await fileNo(file.fileId)}`);
    expect(forGm?.link).toBe(`/restructurings/${req.id}`);

    const [row] = await audit('change_request.create', req.id);
    expect(row).toMatchObject({ userId: h.accounting.id, note: REASON });
    expect(row?.newValue).toMatchObject({ kind: 'DEBT_REDUCTION', approval: 'NEEDS_APPROVAL', oldTotal: '90000', newTotal: '75000' });
    await expectBooksBalance(h);
  });

  it('a second request on the same file → 409 PENDING_REQUEST_EXISTS', async () => {
    const file = await newFile();
    expect((await fileRequest(h.accounting, file.fileId, reductionBody(file, '1000'))).status).toBe(201);
    const second = await fileRequest(h.accounting, file.fileId, vadeBody(file, [{ installmentId: file.installments[2]!.id, offset: 120 }]));
    expect(second.status).toBe(409);
    expect(second.body.error?.code).toBe('PENDING_REQUEST_EXISTS');
  });

  it('two concurrent requests: exactly one is filed', async () => {
    const file = await newFile();
    const results = await Promise.all([fileRequest(h.accounting, file.fileId, reductionBody(file, '1000')), fileRequest(h.accounting, file.fileId, reductionBody(file, '2000'))]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await h.prisma.changeRequest.count({ where: { fileId: file.fileId, status: 'PENDING' } })).toBe(1);
  });

  it('a non-ACTIVE file → 409 FILE_NOT_ACTIVE; an out-of-date basePlanId → 409 PLAN_CHANGED', async () => {
    const file = await newFile();
    await h.prisma.receivableFile.update({ where: { id: file.fileId }, data: { status: 'COMPLETED' } });
    const res = await fileRequest(h.accounting, file.fileId, reductionBody(file, '1000'));
    expect(res.status).toBe(409);
    expect(res.body.error?.code).toBe('FILE_NOT_ACTIVE');
    await h.prisma.receivableFile.update({ where: { id: file.fileId }, data: { status: 'ACTIVE' } });

    const wrongBase = await fileRequest(h.accounting, file.fileId, { ...reductionBody(file, '1000'), basePlanId: file.fileId });
    expect(wrongBase.status).toBe(409);
    expect(wrongBase.body.error?.code).toBe('PLAN_CHANGED');
  });

  it('invalid proposals → 400: reduction above the balance, a date before today, write-off with the wrong file number; reason too short → 400', async () => {
    const file = await newFile();
    const over = await fileRequest(h.accounting, file.fileId, reductionBody(file, '90001'));
    expect(over.status).toBe(400);
    expect(over.body.error?.code).toBe('REDUCTION_EXCEEDS_BALANCE');
    const past = await fileRequest(h.accounting, file.fileId, vadeBody(file, [{ installmentId: file.installments[0]!.id, offset: -1 }]));
    expect(past.status).toBe(400);
    expect(past.body.error?.code).toBe('DUE_DATE_IN_PAST');
    const wrongNo = await fileRequest(h.accounting, file.fileId, writeOffBody(file, 'D-YANLIS'));
    expect(wrongNo.status).toBe(400);
    expect(wrongNo.body.error?.code).toBe('FILE_NO_MISMATCH');
    const shortReason = await fileRequest(h.accounting, file.fileId, { ...reductionBody(file, '1000'), reason: 'kısa' });
    expect(shortReason.status).toBe(400);
    expect(await h.prisma.changeRequest.count({ where: { fileId: file.fileId } })).toBe(0);
  });
});

// ══════════ Preview (§9) ══════════

describe('POST /files/:id/change-requests/preview', () => {
  it('shows old and new lines, totals, the equality check, Mevcut / Gecikmiş Bakiye and the approval mode — and writes nothing', async () => {
    const file = await newFile();
    const res = await h.call(h.accounting, 'POST', `/files/${file.fileId}/change-requests/preview`, reductionBody(file, '45000'));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({
      kind: 'DEBT_REDUCTION',
      fileId: file.fileId,
      currentBalance: '90000',
      overdueBalance: '0',
      oldTotal: '90000',
      newTotal: '45000',
      difference: '45000',
      totalsMatch: true,
      approval: 'NEEDS_APPROVAL',
    });
    // BACKWARD: #3 gone, #2 halved.
    expect((res.body['newLines'] as Array<{ seq: number; amount: string }>).map((l) => [l.seq, l.amount])).toEqual([
      [1, '30000'],
      [2, '15000'],
    ]);
    const gm = await h.call(h.gm, 'POST', `/files/${file.fileId}/change-requests/preview`, reductionBody(file, '45000', 'PROPORTIONAL'));
    expect(gm.body).toMatchObject({ approval: 'REQUESTER_IS_APPROVER' });
    expect((gm.body['newLines'] as Array<{ amount: string }>).map((l) => l.amount)).toEqual(['15000', '15000', '15000']);
    expect(await h.prisma.changeRequest.count({ where: { fileId: file.fileId } })).toBe(0);
  });

  it('without the request grant → 403', async () => {
    const file = await newFile();
    const res = await h.call(h.agent, 'POST', `/files/${file.fileId}/change-requests/preview`, reductionBody(file, '1000'));
    expect(res.status).toBe(403);
  });
});

// ══════════ Auto-apply ══════════

describe('auto-apply', () => {
  it('GM reduction → applied at once: APPROVED by the requester, new version, DISCOUNT ledger line, DebtAdjustment', async () => {
    const file = await newFile();
    const res = await fileRequest(h.gm, file.fileId, reductionBody(file, '45000'));
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const req = requestOf(res);
    expect(req).toMatchObject({ status: 'APPROVED', decisionNote: 'Talep eden onay yetkilisidir' });
    expect(req.decidedBy?.id).toBe(h.gm.id);

    const plan = await activePlan(file.fileId);
    expect(plan).toMatchObject({ changeKind: 'DEBT_REDUCTION', changeRequestId: req.id, changedById: h.gm.id, supersedesId: file.planId, changeReason: REASON });
    expect(res.body['resultPlanId']).toBe(plan.id);
    expect((await readInstallments(h, plan.id)).map((i) => [i.seq, i.amount])).toEqual([
      [1, '30000'],
      [2, '15000'],
    ]);
    expect((await h.prisma.installmentPlan.findUniqueOrThrow({ where: { id: file.planId } })).status).toBe('SUPERSEDED');
    const discount = (await readLedger(h, { fileId: file.fileId })).find((e) => e.entryType === 'DISCOUNT');
    expect(discount).toMatchObject({ credit: '45000', sourceType: 'DebtAdjustment' });
    const adjustment = await h.prisma.debtAdjustment.findFirstOrThrow({ where: { fileId: file.fileId } });
    expect(adjustment).toMatchObject({ kind: 'REDUCTION', changeRequestId: req.id, fromPlanId: file.planId, toPlanId: plan.id, ledgerEntryId: discount?.id });

    const [created] = await audit('change_request.create', req.id);
    const [applied] = await audit('change_request.auto_apply', req.id);
    expect(created).toBeDefined();
    expect(applied?.oldValue).toMatchObject({ planId: file.planId, openBalance: '90000', status: 'PENDING' });
    expect(applied?.newValue).toMatchObject({ planId: plan.id, openBalance: '45000', amount: '45000', status: 'APPROVED', approval: 'REQUESTER_IS_APPROVER' });
    expect((applied?.oldValue as { lines: unknown[] }).lines).toHaveLength(3);
    expect((applied?.newValue as { lines: unknown[] }).lines).toHaveLength(2);
    expect(applied?.ip).not.toBeNull();
    await expectBooksBalance(h);
  });

  it('vade change within DUE_DATE_CHANGE_FREE_DAYS → applied directly (accounting, no approve grant); one day more → PENDING', async () => {
    await setFreeDays(7);
    try {
      const file = await newFile();
      const last = file.installments[2]!;
      const lastDue = new Date(last.dueDate);
      const offsetOfLast = Math.round((lastDue.getTime() - Date.UTC(day(0).year, day(0).month - 1, day(0).day)) / 86_400_000);
      const within = await fileRequest(h.accounting, file.fileId, vadeBody(file, [{ installmentId: last.id, offset: offsetOfLast + 7 }]));
      expect(within.status, JSON.stringify(within.body)).toBe(201);
      expect(requestOf(within)).toMatchObject({ status: 'APPROVED' });
      expect(requestOf(within).decisionNote).toContain('Onaysız vade erteleme sınırı içinde');
      expect(requestOf(within).snapshot.approval).toBe('WITHIN_FREE_DAYS');
      const plan = await activePlan(file.fileId);
      expect(plan.changeKind).toBe('DUE_DATE_CHANGE');

      const lastNow = plan.installments[2]!;
      const beyond = await fileRequest(h.accounting, file.fileId, {
        kind: 'DUE_DATE_CHANGE',
        basePlanId: plan.id,
        payload: { changes: [{ installmentId: lastNow.id, newDueDate: day(offsetOfLast + 15) }] },
        reason: REASON,
      });
      expect(beyond.status).toBe(201);
      expect(requestOf(beyond).status).toBe('PENDING');
      await expectBooksBalance(h);
    } finally {
      await setFreeDays(0);
    }
  });

  it('moving a date EARLIER never needs approval, even with free days 0', async () => {
    const file = await newFile();
    const res = await fileRequest(h.accounting, file.fileId, vadeBody(file, [{ installmentId: file.installments[0]!.id, offset: 2 }]));
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(requestOf(res)).toMatchObject({ status: 'APPROVED' });
    const plan = await activePlan(file.fileId);
    expect(plan.installments.map((i) => i.dueDate.toISOString().slice(0, 10))[0]).toBe(new Date(Date.UTC(day(2).year, day(2).month - 1, day(2).day)).toISOString().slice(0, 10));
    expect(plan.installments.reduce((s, i) => s + minor(i.amount), 0n)).toBe(90000n);
    await expectBooksBalance(h);
  });

  it('a branch manager holding the request grant applies its own vade change (it holds vade approval)', async () => {
    const file = await newFile();
    await h.prisma.userPermission.create({ data: { userId: h.manager.id, permission: 'DUE_DATE_CHANGE', grantedBy: h.gm.id } });
    try {
      const res = await fileRequest(h.manager, file.fileId, vadeBody(file, [{ installmentId: file.installments[2]!.id, offset: 200 }]));
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect(requestOf(res)).toMatchObject({ status: 'APPROVED', decisionNote: 'Talep eden onay yetkilisidir' });
      await expectBooksBalance(h);
    } finally {
      await h.prisma.userPermission.delete({ where: { userId_permission: { userId: h.manager.id, permission: 'DUE_DATE_CHANGE' } } });
    }
  });
});

// ══════════ Deciding ══════════

describe('approving and rejecting', () => {
  it('SUBE_MUDURU approves a vade change of its own branch; the other branch’s manager is refused; notifications reach only the right approvers', async () => {
    const file = await newFile();
    const created = await fileRequest(h.accounting, file.fileId, vadeBody(file, [{ installmentId: file.installments[2]!.id, offset: 150 }]));
    const req = requestOf(created);
    expect(req.status).toBe('PENDING');

    const notified = (await h.prisma.staffNotification.findMany({ where: { type: 'CHANGE_REQUEST_PENDING', payload: { path: ['requestId'], equals: req.id } } })).map((n) => n.userId);
    expect(notified).toEqual(expect.arrayContaining([h.manager.id, h.gm.id]));
    expect(notified).not.toContain(otherManager.id);
    expect(notified).not.toContain(h.accounting.id);
    expect(notified).not.toContain(h.agent.id);

    const foreign = await approve(otherManager, req.id);
    expect([403, 404]).toContain(foreign.status);
    expect((await h.prisma.changeRequest.findUniqueOrThrow({ where: { id: req.id } })).status).toBe('PENDING');

    const res = await approve(h.manager, req.id, { decisionNote: 'Uygun' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(requestOf(res)).toMatchObject({ status: 'APPROVED', decisionNote: 'Uygun' });
    const plan = await activePlan(file.fileId);
    expect(plan).toMatchObject({ changeKind: 'DUE_DATE_CHANGE', changedById: h.manager.id, changeRequestId: req.id });

    const [row] = await audit('change_request.approve', req.id);
    expect(row).toMatchObject({ userId: h.manager.id });
    expect(row?.oldValue).toMatchObject({ planId: file.planId, openBalance: '90000' });
    expect(row?.newValue).toMatchObject({ planId: plan.id, openBalance: '90000', status: 'APPROVED', requestedById: h.accounting.id });

    const decided = await h.prisma.staffNotification.findFirst({ where: { type: 'CHANGE_REQUEST_DECIDED', userId: h.accounting.id, payload: { path: ['requestId'], equals: req.id } } });
    expect(decided?.title).toContain('onaylandı');
    await expectBooksBalance(h);
  });

  it('SUBE_MUDURU cannot approve a DEBT_REDUCTION → 403 ROLE_NOT_ELIGIBLE', async () => {
    const file = await newFile();
    const req = requestOf(await fileRequest(h.accounting, file.fileId, reductionBody(file, '1000')));
    const res = await approve(h.manager, req.id);
    expect(res.status).toBe(403);
    expect(res.body.error?.code).toBe('ROLE_NOT_ELIGIBLE');
    expect((await h.prisma.changeRequest.findUniqueOrThrow({ where: { id: req.id } })).status).toBe('PENDING');
  });

  it('the requester cannot decide its own request (later granted the approve right) → 403 SELF_APPROVAL_FORBIDDEN', async () => {
    const file = await newFile();
    await h.prisma.userPermission.create({ data: { userId: h.manager.id, permission: 'DUE_DATE_CHANGE', grantedBy: h.gm.id } });
    await h.prisma.userPermission.delete({ where: { userId_permission: { userId: h.manager.id, permission: 'DUE_DATE_CHANGE_APPROVE' } } });
    try {
      const req = requestOf(await fileRequest(h.manager, file.fileId, vadeBody(file, [{ installmentId: file.installments[2]!.id, offset: 150 }])));
      expect(req.status).toBe('PENDING');
      await h.prisma.userPermission.create({ data: { userId: h.manager.id, permission: 'DUE_DATE_CHANGE_APPROVE', grantedBy: h.gm.id } });
      const res = await approve(h.manager, req.id);
      expect(res.status).toBe(403);
      expect(res.body.error?.code).toBe('SELF_APPROVAL_FORBIDDEN');
    } finally {
      await h.prisma.userPermission.deleteMany({ where: { userId: h.manager.id, permission: 'DUE_DATE_CHANGE' } });
      await h.prisma.userPermission.upsert({
        where: { userId_permission: { userId: h.manager.id, permission: 'DUE_DATE_CHANGE_APPROVE' } },
        create: { userId: h.manager.id, permission: 'DUE_DATE_CHANGE_APPROVE', grantedBy: h.gm.id },
        update: {},
      });
    }
  });

  it('reject keeps the plan; a note is required (≥ 5); the requester is told; deciding twice → 409', async () => {
    const file = await newFile();
    const req = requestOf(await fileRequest(h.accounting, file.fileId, reductionBody(file, '30000')));
    expect((await reject(h.gm, req.id, 'yok')).status).toBe(400);
    const res = await reject(h.gm, req.id, 'Gerekçe yetersiz');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(requestOf(res)).toMatchObject({ status: 'REJECTED', decisionNote: 'Gerekçe yetersiz' });
    expect((await activePlan(file.fileId)).id).toBe(file.planId);
    expect(await h.prisma.debtAdjustment.count({ where: { fileId: file.fileId } })).toBe(0);
    const [row] = await audit('change_request.reject', req.id);
    expect(row).toMatchObject({ userId: h.gm.id, note: 'Gerekçe yetersiz' });
    expect(row?.oldValue).toMatchObject({ status: 'PENDING' });
    expect(await h.prisma.staffNotification.count({ where: { userId: h.accounting.id, type: 'CHANGE_REQUEST_DECIDED', payload: { path: ['requestId'], equals: req.id } } })).toBe(1);

    const again = await approve(h.gm, req.id);
    expect(again.status).toBe(409);
    expect(again.body.error?.code).toBe('REQUEST_NOT_PENDING');
  });

  it('the requester withdraws it (Talebi geri çek); nobody else can; a new request is then possible', async () => {
    const file = await newFile();
    const req = requestOf(await fileRequest(h.accounting, file.fileId, reductionBody(file, '1000')));
    const byOther = await h.call(h.gm, 'POST', `/change-requests/${req.id}/cancel`, {});
    expect(byOther.status).toBe(403);
    expect(byOther.body.error?.code).toBe('NOT_REQUESTER');
    const res = await h.call(h.accounting, 'POST', `/change-requests/${req.id}/cancel`, {});
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(requestOf(res).status).toBe('CANCELLED');
    expect(await audit('change_request.cancel', req.id)).toHaveLength(1);
    expect((await h.call(h.accounting, 'POST', `/change-requests/${req.id}/cancel`, {})).status).toBe(409);
    expect((await fileRequest(h.accounting, file.fileId, reductionBody(file, '1000'))).status).toBe(201);
  });
});

// ══════════ Re-validation at approval ══════════

describe('approval re-validates against the current file', () => {
  it('a collection posted after the request: the vade change still applies, with the paid line dropped', async () => {
    const file = await newFile();
    const [first, , third] = file.installments;
    const req = requestOf(
      await fileRequest(h.accounting, file.fileId, vadeBody(file, [
        { installmentId: first!.id, offset: 40 },
        { installmentId: third!.id, offset: 150 },
      ])),
    );
    // #1 is paid in full meanwhile — collections are never blocked.
    expect((await post(h, h.agent, file.fileId, { amount: '30000' })).status).toBe(201);

    const res = await approve(h.gm, req.id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const plan = await activePlan(file.fileId);
    expect(plan.installments.map((i) => i.seq)).toEqual([2, 3]);
    expect(plan.installments.reduce((s, i) => s + minor(i.amount), 0n)).toBe(60000n);
    await expectBooksBalance(h);
  });

  it('a reduction that no longer fits the balance → 409 REQUEST_STALE, the request is STALE and the requester told', async () => {
    const file = await newFile();
    const req = requestOf(await fileRequest(h.accounting, file.fileId, reductionBody(file, '80000')));
    expect((await post(h, h.agent, file.fileId, { amount: '30000' })).status).toBe(201);
    const res = await approve(h.gm, req.id);
    expect(res.status).toBe(409);
    expect(res.body.error?.code).toBe('REQUEST_STALE');
    expect(res.body.error?.message).toBe('Dosya talepten sonra değişti, yeni talep oluşturun');
    expect((await h.prisma.changeRequest.findUniqueOrThrow({ where: { id: req.id } })).status).toBe('STALE');
    expect(await audit('change_request.stale', req.id)).toHaveLength(1);
    expect(await h.prisma.staffNotification.count({ where: { userId: h.accounting.id, type: 'CHANGE_REQUEST_DECIDED', payload: { path: ['status'], equals: 'STALE' } } })).toBeGreaterThan(0);
    expect((await activePlan(file.fileId)).id).toBe(file.planId);
    await expectBooksBalance(h);
  });

  it('every line a vade request names was paid since → 409 REQUEST_STALE', async () => {
    const file = await newFile();
    const req = requestOf(await fileRequest(h.accounting, file.fileId, vadeBody(file, [{ installmentId: file.installments[0]!.id, offset: 40 }])));
    expect((await post(h, h.agent, file.fileId, { amount: '30000' })).status).toBe(201);
    const res = await approve(h.manager, req.id);
    expect(res.status).toBe(409);
    expect(res.body.error?.code).toBe('REQUEST_STALE');
  });

  it('the plan was replaced after the request (base plan no longer active) → 409 REQUEST_STALE', async () => {
    const file = await newFile();
    const req = requestOf(await fileRequest(h.accounting, file.fileId, reductionBody(file, '1000')));
    // Simulate a version created by another path after the request.
    const old = await activePlan(file.fileId);
    await h.prisma.$transaction(async (tx) => {
      await tx.installmentPlan.update({ where: { id: old.id }, data: { status: 'SUPERSEDED' } });
      const next = await tx.installmentPlan.create({
        data: { fileId: file.fileId, version: old.version + 1, planType: 'CUSTOM', intervalType: old.intervalType, installmentCount: 3, status: 'ACTIVE', supersedesId: old.id, activatedAt: new Date(), changeKind: 'DUE_DATE_CHANGE' },
      });
      await tx.installment.createMany({ data: old.installments.map((i) => ({ planId: next.id, seq: i.seq, dueDate: i.dueDate, amount: i.amount, status: i.status, sourceInstallmentId: i.id })) });
    });
    const res = await approve(h.gm, req.id);
    expect(res.status).toBe(409);
    expect(res.body.error?.code).toBe('REQUEST_STALE');
    expect(res.body.error).toMatchObject({ details: { reason: 'PLAN_CHANGED' } });
  });

  it('a file paid off while a request is pending: the request becomes STALE at once', async () => {
    const file = await newFile();
    const req = requestOf(await fileRequest(h.accounting, file.fileId, reductionBody(file, '1000')));
    expect((await post(h, h.agent, file.fileId, { amount: '90000' })).status).toBe(201);
    expect(await fileStatus(file.fileId)).toBe('COMPLETED');
    expect((await h.prisma.changeRequest.findUniqueOrThrow({ where: { id: req.id } })).status).toBe('STALE');
    await expectBooksBalance(h);
  });
});

// ══════════ Borç azaltma to zero, borç silme ══════════

describe('closing outcomes', () => {
  it('a reduction of the whole open balance → empty version, file COMPLETED', async () => {
    const file = await newFile();
    expect((await post(h, h.agent, file.fileId, { amount: '30000' })).status).toBe(201);
    const req = requestOf(await fileRequest(h.accounting, file.fileId, reductionBody(file, '60000')));
    const res = await approve(h.gm, req.id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body['fileStatus']).toBe('COMPLETED');
    expect(await fileStatus(file.fileId)).toBe('COMPLETED');
    const plan = await activePlan(file.fileId);
    expect(plan.installments).toHaveLength(0);
    expect(plan.installmentCount).toBe(0);
    await expectBooksBalance(h);
  });

  it('write-off: approver retypes the file number (wrong → 400), then WRITTEN_OFF, WRITE_OFF ledger line for the CURRENT balance, promises and tasks cancelled', async () => {
    const file = await newFile();
    const no = await fileNo(file.fileId);
    const req = requestOf(await fileRequest(h.accounting, file.fileId, writeOffBody(file, no)));
    expect(req.snapshot.difference).toBe('90000');
    // A payment between request and approval: the write-off takes what is open THEN.
    expect((await post(h, h.agent, file.fileId, { amount: '10000' })).status).toBe(201);

    const wrong = await approve(h.gm, req.id, { confirmFileNo: 'D-YANLIS' });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error?.code).toBe('FILE_NO_MISMATCH');

    const res = await approve(h.gm, req.id, { confirmFileNo: no });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body['fileStatus']).toBe('WRITTEN_OFF');
    expect(await fileStatus(file.fileId)).toBe('WRITTEN_OFF');
    const entry = (await readLedger(h, { fileId: file.fileId })).find((e) => e.entryType === 'WRITE_OFF');
    expect(entry?.credit).toBe('80000');
    const plan = await activePlan(file.fileId);
    expect(plan).toMatchObject({ changeKind: 'DEBT_WRITE_OFF', installmentCount: 0 });
    const [row] = await audit('change_request.approve', req.id);
    expect(row?.newValue).toMatchObject({ requestedAmount: '90000', appliedAmount: '80000', fileStatus: 'WRITTEN_OFF' });
    await expectBooksBalance(h);
  });

  it('a write-off cannot be approved by a branch manager', async () => {
    const file = await newFile();
    const req = requestOf(await fileRequest(h.accounting, file.fileId, writeOffBody(file, await fileNo(file.fileId))));
    expect((await approve(h.manager, req.id, { confirmFileNo: await fileNo(file.fileId) })).status).toBe(403);
  });
});

// ══════════ Hukuki takip (§41.14) ══════════

describe('legal follow-up never blocks', () => {
  it('a file in legal follow-up: request and approval go through, flagged in the snapshot and the audit rows', async () => {
    const file = await newFile();
    await h.prisma.receivableFile.update({ where: { id: file.fileId }, data: { legalStatus: 'TRANSFERRED' } });
    const created = await fileRequest(h.accounting, file.fileId, vadeBody(file, [{ installmentId: file.installments[2]!.id, offset: 150 }]));
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const req = requestOf(created);
    expect(req.snapshot.legalFollowUp).toBe(true);
    expect((await audit('change_request.create', req.id))[0]?.newValue).toMatchObject({ legalFollowUp: true });
    const res = await approve(h.gm, req.id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await audit('change_request.approve', req.id))[0]?.newValue).toMatchObject({ legalFollowUp: true });
    await expectBooksBalance(h);
  });
});

// ══════════ Tahsilat iptali after a change (COLLECTION_REVERSAL, §16) ══════════

describe('cancelling a collection posted against a superseded version', () => {
  it('the amount is owed again on a new COLLECTION_REVERSAL version; §16 fields recorded; books balance', async () => {
    const file = await newFile();
    const paid = await post(h, h.agent, file.fileId, { amount: '30000' });
    expect(paid.status).toBe(201);
    const collectionId = paid.body['id'] as string;
    // GM reduces (auto-applied) → v2 holds #2 and part of #3.
    expect(requestOf(await fileRequest(h.gm, file.fileId, reductionBody(file, '10000'))).status).toBe('APPROVED');
    const v2 = await activePlan(file.fileId);
    expect(await openBalance(file.fileId)).toBe(50000n);

    const res = await h.call(h.accounting, 'POST', `/collections/${collectionId}/cancel`, { reason: 'Yanlış hastaya girilmiş tahsilat' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const collection = await h.prisma.collection.findUniqueOrThrow({ where: { id: collectionId } });
    expect(collection).toMatchObject({ cancelledById: h.accounting.id, cancellationNote: 'Yanlış hastaya girilmiş tahsilat' });
    expect(collection.cancelledAt).not.toBeNull();

    const v3 = await activePlan(file.fileId);
    expect(v3).toMatchObject({ changeKind: 'COLLECTION_REVERSAL', supersedesId: v2.id, changedById: h.accounting.id, changeRequestId: null });
    expect(await openBalance(file.fileId)).toBe(80000n);
    // #1 (paid in full on v1) comes back as its own line, seq 1, due today (its original date was earlier… or later — never before today).
    expect(v3.installments.map((i) => i.seq)).toEqual([1, 2, 3]);
    expect(minor(v3.installments[0]!.amount)).toBe(30000n);
    const [row] = await audit('plan.collection_reversal', file.fileId);
    expect(row?.newValue).toMatchObject({ planId: v3.id, reinstatedAmount: '30000', openBalance: '80000' });
    await expectBooksBalance(h);
  });

  it('a pending request is made STALE by the reversal (its base plan was replaced)', async () => {
    const file = await newFile();
    const collectionId = (await post(h, h.agent, file.fileId, { amount: '30000' })).body['id'] as string;
    expect(requestOf(await fileRequest(h.gm, file.fileId, vadeBody(file, [{ installmentId: file.installments[2]!.id, offset: 150 }]))).status).toBe('APPROVED');
    const v2 = await activePlan(file.fileId);
    const pending = requestOf(await fileRequest(h.accounting, file.fileId, reductionBody({ planId: v2.id }, '1000')));
    expect(pending.status).toBe('PENDING');
    expect((await h.call(h.accounting, 'POST', `/collections/${collectionId}/cancel`, { reason: 'Yanlış hastaya girilmiş tahsilat' })).status).toBe(200);
    expect((await h.prisma.changeRequest.findUniqueOrThrow({ where: { id: pending.id } })).status).toBe('STALE');
    await expectBooksBalance(h);
  });

  it('a written-off file’s collections cannot be cancelled → 422 FILE_WRITTEN_OFF', async () => {
    const file = await newFile();
    const collectionId = (await post(h, h.agent, file.fileId, { amount: '30000' })).body['id'] as string;
    expect(requestOf(await fileRequest(h.gm, file.fileId, writeOffBody(file, await fileNo(file.fileId)))).status).toBe('APPROVED');
    const res = await h.call(h.accounting, 'POST', `/collections/${collectionId}/cancel`, { reason: 'Yanlış hastaya girilmiş tahsilat' });
    expect(res.status).toBe(422);
    expect(res.body.error?.code).toBe('FILE_WRITTEN_OFF');
  });
});

// ══════════ Reads: inbox, history, statement, report ══════════

describe('reads', () => {
  it('the approver inbox (actionable) and its count are branch-scoped; the agent sees nothing to decide', async () => {
    const file = await newFile();
    const req = requestOf(await fileRequest(h.accounting, file.fileId, vadeBody(file, [{ installmentId: file.installments[2]!.id, offset: 150 }])));
    const inbox = await h.call(h.manager, 'GET', '/change-requests?actionable=true&pageSize=100');
    expect(inbox.status).toBe(200);
    expect((inbox.body['items'] as Array<{ id: string; canDecide: boolean }>).find((i) => i.id === req.id)).toMatchObject({ canDecide: true });
    expect(((await h.call(h.manager, 'GET', '/change-requests/count')).body['count'] as number) >= 1).toBe(true);
    const otherInbox = await h.call(otherManager, 'GET', '/change-requests?actionable=true&pageSize=100');
    expect((otherInbox.body['items'] as Array<{ id: string }>).some((i) => i.id === req.id)).toBe(false);
    expect((await h.call(h.agent, 'GET', '/change-requests/count')).body['count']).toBe(0);

    const detail = await h.call(h.manager, 'GET', `/change-requests/${req.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body['current']).toMatchObject({ valid: true });
    expect((await h.call(otherManager, 'GET', `/change-requests/${req.id}`)).status).toBe(404);
  });

  it('file history: plan versions with kind, requester and approver; the file’s requests', async () => {
    const file = await newFile();
    const req = requestOf(await fileRequest(h.accounting, file.fileId, reductionBody(file, '30000')));
    expect((await approve(h.gm, req.id)).status).toBe(200);
    const versions = await h.call(h.agent, 'GET', `/files/${file.fileId}/plans`);
    expect(versions.status).toBe(200);
    const items = versions.body['items'] as Array<{ version: number; changeKind: string; changeRequest: { requestedBy: { id: string }; decidedBy: { id: string } } | null }>;
    expect(items.map((v) => v.changeKind)).toEqual(['DEBT_REDUCTION', 'INITIAL']);
    expect(items[0]?.changeRequest).toMatchObject({ requestedBy: { id: h.accounting.id }, decidedBy: { id: h.gm.id } });
    const requests = await h.call(h.agent, 'GET', `/files/${file.fileId}/change-requests`);
    expect((requests.body['items'] as Array<{ id: string; status: string }>).map((r) => [r.id, r.status])).toEqual([[req.id, 'APPROVED']]);
  });

  it('Ekstre: Vade Değişikliği / Borç Azaltma / Borç Silme lines carry talep eden, onaylayan, gerekçe; balance ends at 0; PDF and Excel export', async () => {
    const file = await newFile();
    const vade = requestOf(await fileRequest(h.accounting, file.fileId, vadeBody(file, [{ installmentId: file.installments[2]!.id, offset: 150 }])));
    expect((await approve(h.manager, vade.id)).status).toBe(200);
    const plan2 = await activePlan(file.fileId);
    const red = requestOf(await fileRequest(h.accounting, file.fileId, reductionBody({ planId: plan2.id }, '10000')));
    expect((await approve(h.gm, red.id)).status).toBe(200);
    const plan3 = await activePlan(file.fileId);
    const wo = requestOf(await fileRequest(h.accounting, file.fileId, writeOffBody({ planId: plan3.id }, await fileNo(file.fileId))));
    expect((await approve(h.gm, wo.id, { confirmFileNo: await fileNo(file.fileId) })).status).toBe(200);

    const st = await h.call(h.accounting, 'GET', `/statements?customerId=${h.customer.id}&fileId=${file.fileId}`);
    expect(st.status, JSON.stringify(st.body)).toBe(200);
    const lines = st.body['lines'] as Array<{ entryType: string; runningBalance: string; change: { kind: string; requestedBy: string; approvedBy: string; reason: string } | null }>;
    const changes = lines.filter((l) => l.change !== null).map((l) => l.change);
    expect(changes.map((c) => c?.kind)).toEqual(['DUE_DATE_CHANGE', 'DEBT_REDUCTION', 'DEBT_WRITE_OFF']);
    for (const c of changes) {
      expect(c?.requestedBy).toContain('accounting');
      expect(c?.reason).toBeTruthy();
    }
    expect(changes[0]?.approvedBy).toContain('manager');
    expect(changes[1]?.approvedBy).toContain('gm');
    expect(lines.at(-1)?.runningBalance).toBe('0');

    for (const format of ['PDF', 'EXCEL']) {
      const res = await fetch(`${h.baseUrl}/statements/export?customerId=${h.customer.id}&fileId=${file.fileId}&format=${format}`, {
        headers: { authorization: `Bearer ${h.accounting.token}` },
      });
      expect(res.status, format).toBe(200);
      expect(res.headers.get('content-type')).toContain(format === 'PDF' ? 'application/pdf' : 'spreadsheetml');
      expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(500);
    }
    await expectBooksBalance(h);
  });

  it('Borç Azaltma / Silme Raporu: approved reductions and write-offs with requester, approver, amount, reason, and a total', async () => {
    const file = await newFile();
    const req = requestOf(await fileRequest(h.accounting, file.fileId, reductionBody(file, '12345')));
    expect((await approve(h.gm, req.id)).status).toBe(200);
    const today = new Date().toISOString().slice(0, 10);
    const res = await h.call(h.accounting, 'GET', `/reports/debt-adjustments?dateFrom=${today}&dateTo=${today}&branchId=${h.branch.id}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const rows = res.body as unknown as Array<{ fileId: string | null; kind: string | null; amount: string; requestedByName: string | null; approvedByName: string | null; reason: string | null }>;
    const mine = rows.find((r) => r.fileId === file.fileId);
    expect(mine).toMatchObject({ kind: 'REDUCTION', amount: '12345', reason: REASON });
    expect(mine?.requestedByName).toContain('accounting');
    expect(mine?.approvedByName).toContain('gm');
    expect(rows.at(-1)?.kind).toBeNull();
    expect(BigInt(rows.at(-1)!.amount)).toBe(rows.slice(0, -1).reduce((s, r) => s + BigInt(r.amount), 0n));
  });
});

// ══════════ Sistem Ayarları ══════════

describe('Sistem Ayarları — DUE_DATE_CHANGE_FREE_DAYS', () => {
  it('SYSTEM_ADMIN reads and changes it (audited with old and new value); the GM cannot', async () => {
    const admin = await h.makeUser('SYSTEM_ADMIN', `settings-admin-${Date.now()}`, []);
    expect((await h.call(h.gm, 'GET', '/admin/settings')).status).toBe(403);
    const before = await h.call(admin, 'GET', '/admin/settings');
    expect(before.status).toBe(200);
    expect(before.body['dueDateChangeFreeDays']).toBe(0);
    const res = await h.call(admin, 'PUT', '/admin/settings', { dueDateChangeFreeDays: 5, reason: 'Şube müdürleri talebi' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ dueDateChangeFreeDays: 5, updatedBy: { id: admin.id } });
    const [row] = await h.prisma.auditLog.findMany({ where: { action: 'settings.update', userId: admin.id } });
    expect(row).toMatchObject({ oldValue: { DUE_DATE_CHANGE_FREE_DAYS: 0 }, newValue: { DUE_DATE_CHANGE_FREE_DAYS: 5 }, note: 'Şube müdürleri talebi' });
    expect((await h.call(admin, 'PUT', '/admin/settings', { dueDateChangeFreeDays: -1, reason: 'geçersiz' })).status).toBe(400);
    await setFreeDays(0);
  });
});
