import { DEFAULT_AGING_CLASSES } from '@alacak-takip/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createActiveFile, day, setupHarness, type ActiveFile, type Harness, type Json } from './support/moneyHarness.js';

// Spec gap fixes (2026-11-01): §20 gecikme sınıfları in Sistem Ayarları,
// the §3 menu lists (Taksit Planları, Gecikmiş Alacaklar, Hukuki Takip
// Adayları, İadeler), §38 search by Dosya No, §30 aging row → customer
// list, §4 KPIs, §21 task dedupe, §39 notifications, §32 / §20 reports.
// Real routes and Postgres. Overdue installments are made by moving a fresh
// plan's due dates into the past (fixture only — the routes under test
// only read them). The harness branch and users are this suite's own, so
// counts under the agent's scope are exact.

let h: Harness;
let fortyDays: ActiveFile & { fileNo: string; customerId: string }; // 40 days late → Yüksek Risk
let hundredDays: ActiveFile & { fileNo: string; customerId: string }; // 100 days late → Hukuki Takip Adayı
let notDue: ActiveFile & { fileNo: string; customerId: string }; // all in the future
let settingBefore: unknown;

const toDate = (d: { year: number; month: number; day: number }): Date => new Date(Date.UTC(d.year, d.month - 1, d.day));

const makeFile = async (total: string, overdueDays: number | null) => {
  await h.freshCustomer();
  const f = await createActiveFile(h, total, { planType: 'EQUAL', count: 2, intervalType: 'MONTHLY', firstDueDate: day(10) });
  if (overdueDays !== null) {
    // First installment overdue by `overdueDays`, the second still ahead.
    const first = f.installments[0];
    if (!first) throw new Error('no installment');
    await h.prisma.installment.update({ where: { id: first.id }, data: { dueDate: toDate(day(-overdueDays)), status: 'OVERDUE' } });
  }
  const file = await h.prisma.receivableFile.findUniqueOrThrow({ where: { id: f.fileId }, select: { fileNo: true, customerId: true } });
  return { ...f, ...file };
};

beforeAll(async () => {
  h = await setupHarness('SPECGAP');
  settingBefore = (await h.prisma.systemSetting.findUnique({ where: { key: 'AGING_BUCKETS' } }))?.value;
  await h.prisma.systemSetting.deleteMany({ where: { key: 'AGING_BUCKETS' } });
  fortyDays = await makeFile('2000000', 40);
  hundredDays = await makeFile('3000000', 100);
  notDue = await makeFile('1000000', null);
}, 90_000);

afterAll(async () => {
  await h.prisma.systemSetting.deleteMany({ where: { key: 'AGING_BUCKETS' } });
  if (settingBefore !== undefined) await h.prisma.systemSetting.create({ data: { key: 'AGING_BUCKETS', value: settingBefore as object } });
  const fileIds = [fortyDays, hundredDays, notDue].map((f) => f.fileId);
  await h.prisma.collectionTask.deleteMany({ where: { fileId: { in: fileIds } } });
  await h.prisma.paymentPromise.deleteMany({ where: { fileId: { in: fileIds } } });
  await h.close();
}, 60_000);

// ══════════ §20 Sistem Ayarları ══════════
describe('§20 gecikme sınıfları in Sistem Ayarları', () => {
  it('defaults when never set; SYSTEM_ADMIN changes the ranges (audited); gaps and overlaps are refused; others may not', async () => {
    const admin = await h.makeUser('SYSTEM_ADMIN', `aging-admin-${Date.now()}`, []);
    const before = await h.call(admin, 'GET', '/admin/settings');
    expect(before.status).toBe(200);
    expect(before.body['agingClasses']).toEqual(DEFAULT_AGING_CLASSES);

    const changed = DEFAULT_AGING_CLASSES.map((c) => (c.code === 'NEW_OVERDUE' ? { ...c, maxDays: 2 } : c.code === 'FIRST_FOLLOW_UP' ? { ...c, minDays: 3 } : c));
    const res = await h.call(admin, 'PUT', '/admin/settings', { agingClasses: changed, reason: 'Yeni gecikme süresi kısaltıldı' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body['agingClasses']).toEqual(changed);
    const audit = await h.prisma.auditLog.findMany({ where: { action: 'settings.update', userId: admin.id } });
    expect(audit).toHaveLength(1); // only the key that changed
    expect(audit[0]).toMatchObject({ oldValue: { AGING_BUCKETS: DEFAULT_AGING_CLASSES }, newValue: { AGING_BUCKETS: changed }, note: 'Yeni gecikme süresi kısaltıldı' });

    const gap = DEFAULT_AGING_CLASSES.map((c) => (c.code === 'FIRST_FOLLOW_UP' ? { ...c, minDays: 5 } : c));
    expect((await h.call(admin, 'PUT', '/admin/settings', { agingClasses: gap, reason: 'boşluklu' })).status).toBe(400);
    const notFirstDay = DEFAULT_AGING_CLASSES.map((c) => (c.code === 'NEW_OVERDUE' ? { ...c, minDays: 2 } : c));
    expect((await h.call(admin, 'PUT', '/admin/settings', { agingClasses: notFirstDay, reason: 'birinci gün değil' })).status).toBe(400);
    const closedLast = DEFAULT_AGING_CLASSES.map((c) => (c.code === 'LEGAL_CANDIDATE' ? { ...c, maxDays: 200 } : c));
    expect((await h.call(admin, 'PUT', '/admin/settings', { agingClasses: closedLast, reason: 'son sınıf kapalı' })).status).toBe(400);
    expect((await h.call(admin, 'PUT', '/admin/settings', { agingClasses: DEFAULT_AGING_CLASSES.slice(1), reason: 'eksik' })).status).toBe(400);

    expect((await h.call(h.gm, 'PUT', '/admin/settings', { agingClasses: DEFAULT_AGING_CLASSES, reason: 'yetkisiz' })).status).toBe(403);

    await h.prisma.systemSetting.deleteMany({ where: { key: 'AGING_BUCKETS' } });
  });
});

// ══════════ §3 menu lists ══════════
type OverdueBody = Json & { classes: Array<{ code: string; fileCount: number; amount: string }>; items: Array<{ fileId: string; agingClass: string; daysOverdue: number }>; total: number };

describe('Gecikmiş Alacaklar (§20)', () => {
  it('groups the overdue installments by class, in the caller’s scope', async () => {
    const res = await h.call(h.agent, 'GET', '/overdue');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const body = res.body as OverdueBody;
    expect(body.classes.map((c) => c.code)).toEqual(DEFAULT_AGING_CLASSES.map((c) => c.code));
    expect(body.classes.find((c) => c.code === 'HIGH_RISK')).toMatchObject({ fileCount: 1, amount: '1000000' });
    expect(body.classes.find((c) => c.code === 'LEGAL_CANDIDATE')).toMatchObject({ fileCount: 1, amount: '1500000' });
    expect(body.items.map((i) => [i.fileId, i.agingClass, i.daysOverdue])).toEqual([
      [hundredDays.fileId, 'LEGAL_CANDIDATE', 100],
      [fortyDays.fileId, 'HIGH_RISK', 40],
    ]);

    const filtered = (await h.call(h.agent, 'GET', '/overdue?agingClass=HIGH_RISK')).body as OverdueBody;
    expect(filtered.items.map((i) => i.fileId)).toEqual([fortyDays.fileId]);
  });

  it('a class change in Sistem Ayarları moves the installments', async () => {
    const wide = DEFAULT_AGING_CLASSES.map((c) =>
      c.code === 'HIGH_RISK' ? { ...c, maxDays: 120 } : c.code === 'VERY_HIGH_RISK' ? { ...c, minDays: 121, maxDays: 150 } : c.code === 'LEGAL_CANDIDATE' ? { ...c, minDays: 151 } : c,
    );
    await h.prisma.systemSetting.create({ data: { key: 'AGING_BUCKETS', value: wide } });
    try {
      const body = (await h.call(h.agent, 'GET', '/overdue')).body as OverdueBody;
      expect(body.classes.find((c) => c.code === 'HIGH_RISK')?.fileCount).toBe(2);
      expect(body.classes.find((c) => c.code === 'LEGAL_CANDIDATE')?.fileCount).toBe(0);
    } finally {
      await h.prisma.systemSetting.deleteMany({ where: { key: 'AGING_BUCKETS' } });
    }
  });

  it('another branch’s agent sees none of it; SYSTEM_ADMIN has no data access', async () => {
    const stranger = await h.makeUser('COLLECTION_AGENT', `od-other-${Date.now()}`, [], 'other');
    const body = (await h.call(stranger, 'GET', '/overdue')).body as OverdueBody;
    expect(body.total).toBe(0);
    const admin = await h.makeUser('SYSTEM_ADMIN', `od-admin-${Date.now()}`, []);
    expect((await h.call(admin, 'GET', '/overdue')).status).toBe(403);
  });
});

describe('Hukuki Takip Adayları (§26)', () => {
  it('lists the files whose oldest overdue installment passed the last class', async () => {
    const res = await h.call(h.agent, 'GET', '/legal/candidates');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body['thresholdDays']).toBe(91);
    const items = res.body['items'] as Array<{ fileId: string; maxDaysOverdue: number; overdueAmount: string; openAmount: string }>;
    expect(items).toEqual([expect.objectContaining({ fileId: hundredDays.fileId, maxDaysOverdue: 100, overdueAmount: '1500000', openAmount: '3000000' })]);
  });
});

describe('Taksit Planları', () => {
  it('lists the active plans with open / overdue amounts and next due date; filters work', async () => {
    const res = await h.call(h.agent, 'GET', '/plans');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const items = res.body['items'] as Array<{ planId: string; fileNo: string; openAmount: string; overdueAmount: string; nextDueDate: string | null }>;
    expect(items).toHaveLength(3);
    expect(items[0]).toMatchObject({ planId: hundredDays.planId, overdueAmount: '1500000', openAmount: '3000000' });
    const overdueOnly = (await h.call(h.agent, 'GET', '/plans?overdueOnly=true')).body['items'] as unknown[];
    expect(overdueOnly).toHaveLength(2);
    const byNo = (await h.call(h.agent, 'GET', `/plans?q=${encodeURIComponent(notDue.fileNo)}`)).body['items'] as Array<{ planId: string }>;
    expect(byNo.map((p) => p.planId)).toEqual([notDue.planId]);
    expect((await h.call(h.agent, 'GET', '/plans?status=SUPERSEDED')).body['total']).toBe(0);
  });
});

describe('İadeler (§18)', () => {
  it('lists refunds with Onaylayan, in scope', async () => {
    await h.prisma.refund.create({
      data: {
        fileId: notDue.fileId,
        customerId: notDue.customerId,
        amount: '250.00',
        currency: 'TRY',
        refundedAt: toDate(day(0)),
        reason: 'Fazla ödeme iadesi',
        method: 'TRANSFER',
        approvedById: h.accounting.id,
        createdById: h.accounting.id,
      },
    });
    const res = await h.call(h.manager, 'GET', '/refunds');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const items = res.body['items'] as Array<{ fileId: string; amount: string; reason: string; approvedBy: { id: string } }>;
    expect(items).toEqual([expect.objectContaining({ fileId: notDue.fileId, amount: '25000', reason: 'Fazla ödeme iadesi', approvedBy: expect.objectContaining({ id: h.accounting.id }) })]);
    const stranger = await h.makeUser('BRANCH_MANAGER', `rf-other-${Date.now()}`, [], 'other');
    expect((await h.call(stranger, 'GET', '/refunds')).body['total']).toBe(0);
  });
});

// ══════════ §38 / §30 customer search ══════════
describe('customer search', () => {
  const ids = (res: { body: Json }) => (res.body['items'] as Array<{ id: string }>).map((c) => c.id).sort();

  it('§38 finds the customer by Dosya No / Alacak No', async () => {
    const res = await h.call(h.agent, 'GET', `/customers?q=${encodeURIComponent(fortyDays.fileNo)}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(ids(res)).toEqual([fortyDays.customerId]);
  });

  it('§30 an aging row opens the customers behind it (including Vadesi Gelmemiş)', async () => {
    expect(ids(await h.call(h.agent, 'GET', '/customers?agingBucket=SERIOUS'))).toEqual([fortyDays.customerId]);
    expect(ids(await h.call(h.agent, 'GET', '/customers?agingBucket=LEGAL_CANDIDATE'))).toEqual([hundredDays.customerId]);
    expect(ids(await h.call(h.agent, 'GET', '/customers?agingBucket=EARLY'))).toEqual([]);
    // Every file still owes a future installment.
    expect(ids(await h.call(h.agent, 'GET', '/customers?agingBucket=NOT_DUE'))).toEqual([fortyDays.customerId, hundredDays.customerId, notDue.customerId].sort());
    expect(ids(await h.call(h.agent, 'GET', '/customers?agingBucket=SERIOUS&type=ORTODONTI'))).toEqual([]);
  });
});

// ══════════ §4 KPIs ══════════
describe('§4 dashboard KPIs', () => {
  it('Risk Altındaki Alacak (31+ gün), Bugün Vadesi Gelen, Hukuki Takipteki Alacak, Bugünkü Ödeme Sözleri', async () => {
    await h.prisma.paymentPromise.create({
      data: { customerId: notDue.customerId, fileId: notDue.fileId, promisedAt: toDate(day(0)), amount: '100.00', currency: 'TRY', interviewAt: toDate(day(-1)), channel: 'PHONE', ownerId: h.agent.id },
    });
    const res = await h.call(h.agent, 'GET', '/dashboard');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const kpis = (res.body['kpis'] ?? res.body) as Record<string, unknown>;
    expect(kpis['atRiskAmount']).toBe('2500000'); // 10.000 + 15.000 ₺
    expect(kpis['dueTodayAmount']).toBe('0');
    expect(kpis['legalFollowUpAmount']).toBe('0'); // nothing handed to legal yet
    expect(kpis['todayPromiseCount']).toBe(1);
  });
});

// ══════════ §21 tasks ══════════
describe('§21 automatic overdue tasks', () => {
  it('one task per installment and class, priority by class; never a second open task after a class change', async () => {
    const { agingTaskGenerator } = await import('../src/services/aging.service.js');
    const { istanbulDate } = await import('../src/services/localDate.util.js');
    const today = istanbulDate(new Date());
    const fileIds = [fortyDays.fileId, hundredDays.fileId];
    // A task left over from the earlier bucket codes, still open.
    const legacy = await h.prisma.collectionTask.create({
      data: {
        customerId: fortyDays.customerId,
        fileId: fortyDays.fileId,
        type: 'OVERDUE_CALL',
        dueDate: toDate(day(0)),
        ownerId: h.agent.id,
        autoCreated: true,
        sourceKey: `OVERDUE:${fortyDays.installments[0]?.id}:SERIOUS`,
      },
    });

    await agingTaskGenerator(today, new Date(), DEFAULT_AGING_CLASSES);
    const tasks = await h.prisma.collectionTask.findMany({ where: { fileId: { in: fileIds }, autoCreated: true }, orderBy: { sourceKey: 'asc' } });
    expect(tasks.filter((t) => t.fileId === fortyDays.fileId).map((t) => t.id)).toEqual([legacy.id]);
    const legal = tasks.filter((t) => t.fileId === hundredDays.fileId);
    expect(legal.map((t) => [t.sourceKey?.split(':')[2], t.priority])).toEqual([['LEGAL_CANDIDATE', 'URGENT']]);

    // A re-run adds nothing.
    await agingTaskGenerator(today, new Date(), DEFAULT_AGING_CLASSES);
    expect(await h.prisma.collectionTask.count({ where: { fileId: { in: fileIds }, autoCreated: true } })).toBe(2);

    // Once the old task is done, the current class gets its own.
    await h.prisma.collectionTask.update({ where: { id: legacy.id }, data: { status: 'DONE', closedAt: new Date() } });
    await agingTaskGenerator(today, new Date(), DEFAULT_AGING_CLASSES);
    const fresh = await h.prisma.collectionTask.findMany({ where: { fileId: fortyDays.fileId, autoCreated: true, status: 'OPEN' } });
    expect(fresh.map((t) => [t.sourceKey?.split(':')[2], t.priority])).toEqual([['HIGH_RISK', 'URGENT']]);
  });
});

// ══════════ §39 notifications ══════════
describe('§39 notifications', () => {
  const mine = (type: string) => h.prisma.staffNotification.findMany({ where: { userId: { in: [h.agent.id, h.manager.id] }, type: type as never } });

  it('Hukuki takip eşiği aşıldı — to the agent and the branch manager, once', async () => {
    const svc = await import('../src/services/staffNotification.service.js');
    const { istanbulDate } = await import('../src/services/localDate.util.js');
    const today = istanbulDate(new Date());
    await svc.notifyLegalThreshold(today, 91);
    await svc.notifyLegalThreshold(today, 91);
    const rows = await mine('LEGAL_THRESHOLD');
    expect(rows.map((r) => r.userId).sort()).toEqual([h.agent.id, h.manager.id].sort());
    expect(rows.every((r) => (r.payload as { fileId: string }).fileId === hundredDays.fileId)).toBe(true);
  });

  it('Vade geçti (fell overdue yesterday), Ödeme sözü bugün, Görev gecikti — idempotent per day', async () => {
    const svc = await import('../src/services/staffNotification.service.js');
    const { istanbulDate } = await import('../src/services/localDate.util.js');
    const today = istanbulDate(new Date());
    const second = notDue.installments[1];
    if (!second) throw new Error('no installment');
    await h.prisma.installment.update({ where: { id: second.id }, data: { dueDate: toDate(day(-1)), status: 'OVERDUE' } });
    await h.prisma.collectionTask.create({
      data: { customerId: notDue.customerId, fileId: notDue.fileId, type: 'OTHER', dueDate: toDate(day(-3)), ownerId: h.agent.id },
    });

    for (let i = 0; i < 2; i += 1) {
      await svc.runOverdueDigest(today);
      await svc.runPromiseDueToday(today);
      await svc.runTaskOverdueDigest(today);
    }
    const overdue = await mine('OVERDUE_DIGEST');
    expect(overdue.map((r) => r.userId).sort()).toEqual([h.agent.id, h.manager.id].sort());
    expect(overdue.find((r) => r.userId === h.agent.id)?.payload).toMatchObject({ installmentCount: 1, fileCount: 1, totals: [{ currency: 'TRY', amount: '500000' }] });
    const promise = await mine('PROMISE_DUE_TODAY');
    expect(promise.map((r) => r.userId)).toEqual([h.agent.id]);
    const late = await mine('TASK_OVERDUE');
    expect(late.map((r) => r.userId)).toEqual([h.agent.id]);
    expect(late[0]?.payload).toMatchObject({ taskCount: 1 });
  });

  it('Ödeme sözü tutulmadı — once per promise', async () => {
    const svc = await import('../src/services/staffNotification.service.js');
    const p = await h.prisma.paymentPromise.create({
      data: { customerId: notDue.customerId, fileId: notDue.fileId, promisedAt: toDate(day(-2)), amount: '50.00', currency: 'TRY', interviewAt: toDate(day(-5)), channel: 'PHONE', ownerId: h.agent.id },
    });
    expect(await svc.notifyPromiseBroken(p)).toBe(1);
    expect(await svc.notifyPromiseBroken(p)).toBe(0);
    expect((await mine('PROMISE_BROKEN')).map((r) => (r.payload as { promiseId: string }).promiseId)).toEqual([p.id]);
  });
});

// ══════════ §32 / §20 reports ══════════
describe('reports', () => {
  it('§20 overdue-classes report: one row per class plus the total', async () => {
    const res = await h.call(h.manager, 'GET', '/reports/overdue-classes');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const rows = res.body as unknown as Array<{ code: string | null; fileCount: number }>;
    expect(rows.map((r) => r.code)).toEqual([...DEFAULT_AGING_CLASSES.map((c) => c.code), null]);
  });

  it('§32 branch performance and §33 staff performance carry the spec’s columns', async () => {
    const range = `dateFrom=${encodeURIComponent(new Date(Date.now() - 60 * 86_400_000).toISOString().slice(0, 10))}&dateTo=${encodeURIComponent(new Date().toISOString().slice(0, 10))}`;
    const branch = await h.call(h.gm, 'GET', `/reports/branch-performance?${range}`);
    expect(branch.status, JSON.stringify(branch.body)).toBe(200);
    const mineRow = (branch.body as unknown as Array<Record<string, unknown>>).find((r) => r['branchId'] === h.branch.id);
    expect(mineRow).toBeDefined();
    expect(Object.keys(mineRow ?? {})).toEqual(expect.arrayContaining(['dueAmount', 'collectedAmount', 'collectionRate', 'overdueAmount', 'overdue30PlusAmount']));

    const staff = await h.call(h.manager, 'GET', `/reports/staff-performance?${range}`);
    expect(staff.status, JSON.stringify(staff.body)).toBe(200);
    const agentRow = (staff.body as unknown as Array<Record<string, unknown>>).find((r) => r['staffId'] === h.agent.id);
    expect(Object.keys(agentRow ?? {})).toEqual(
      expect.arrayContaining(['assignedFileCount', 'dueAmount', 'collectedAmount', 'kpi', 'interactionCount', 'promisesTaken', 'promisesKept', 'promisesBroken', 'recoveredFileCount']),
    );
    expect(agentRow?.['assignedFileCount']).toBe(3);
  });
});
