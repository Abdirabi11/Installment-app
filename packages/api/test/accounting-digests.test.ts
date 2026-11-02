import type { LocalDate } from '@alacak-takip/domain';
import { STAFF_NOTIFICATION_LINKS, type BranchSummaryPayload, type LegalThresholdSummaryPayload } from '@alacak-takip/shared';
import type { InstallmentStatus } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createActiveFile, day, post, setupHarness, type Actor, type ActiveFile, type Harness } from './support/moneyHarness.js';

// ══════════ Part D — Muhasebe digests (§34 "Tahsilat kontrolü", client 2026-11-02) ══════════
// Every active ACCOUNTING user, in their own scope: ONE "Bugün vadesi
// gelen" and ONE "Vadesi geçti" digest per day at 08:30, ONE "Hukuki takip
// eşiği aşıldı" digest per night — never one notification per file. The
// jobs scan the whole test database, so every assertion looks at this
// suite's own branches, files and users; the overall totals are checked for
// consistency with the per-branch breakdown.
// Part C's digest side is here too: an unassigned file's installments reach
// the branch manager's digest, once.

let h: Harness;
let svc: typeof import('../src/services/staffNotification.service.js');
let today: LocalDate;
let todayIso: string;
let yesterdayIso: string;
let branchB: string;
let acct2: Actor;
let acctOff: Actor;

const at = (offset: number): Date => new Date(Date.UTC(today.year, today.month - 1, today.day + offset));
const shift = (offset: number): LocalDate => {
  const d = at(offset);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
};

const files: Record<string, ActiveFile> = {};

// One customer, one file, one installment, moved to the given due date
// (and branch / assignment / status) directly — the digests read exactly
// these columns.
const fileDueOn = async (
  key: string,
  total: string,
  due: Date,
  opts: { branchId?: string; status?: InstallmentStatus; unassigned?: boolean } = {},
): Promise<ActiveFile> => {
  await h.freshCustomer();
  const f = await createActiveFile(h, total, { planType: 'CUSTOM', count: 1, intervalType: 'MONTHLY', firstDueDate: day(10), customLines: [{ dueDate: day(10), amount: total }] });
  const inst = f.installments[0];
  if (!inst) throw new Error('no installment');
  await h.prisma.installment.update({ where: { id: inst.id }, data: { dueDate: due, ...(opts.status ? { status: opts.status } : {}) } });
  if (opts.branchId !== undefined || opts.unassigned) {
    await h.prisma.receivableFile.update({
      where: { id: f.fileId },
      data: { ...(opts.branchId !== undefined ? { branchId: opts.branchId } : {}), ...(opts.unassigned ? { assignedUserId: null } : {}) },
    });
  }
  files[key] = f;
  return f;
};

const notes = (userId: string, type: string) =>
  h.prisma.staffNotification.findMany({ where: { userId, type: type as never }, orderBy: { createdAt: 'asc' } });

const branchEntry = (p: BranchSummaryPayload, branchId: string) => p.branches.find((b) => b.branchId === branchId);

// Overall totals = the sum of the per-branch totals (per currency).
const expectTotalsConsistent = (p: BranchSummaryPayload): void => {
  const sum = new Map<string, bigint>();
  for (const b of p.branches) for (const t of b.totals) sum.set(t.currency, (sum.get(t.currency) ?? 0n) + BigInt(t.amount));
  expect(p.totals.map((t) => [t.currency, BigInt(t.amount)])).toEqual([...sum.entries()].sort(([a], [b]) => a.localeCompare(b)));
  expect(p.installmentCount).toBe(p.branches.reduce((s, b) => s + b.installmentCount, 0));
  expect(p.fileCount).toBe(p.branches.reduce((s, b) => s + b.fileCount, 0));
};

beforeAll(async () => {
  h = await setupHarness('ACDG');
  svc = await import('../src/services/staffNotification.service.js');
  const { istanbulDate } = await import('../src/services/localDate.util.js');
  today = istanbulDate(new Date());
  todayIso = at(0).toISOString().slice(0, 10);
  yesterdayIso = at(-1).toISOString().slice(0, 10);
  branchB = (await h.otherBranch()).id;
  acct2 = await h.makeUser('ACCOUNTING', 'acct-2', [], 'none');
  acctOff = await h.makeUser('ACCOUNTING', 'acct-off', [], 'none');
  await h.prisma.user.update({ where: { id: acctOff.id }, data: { isActive: false } });

  // Due today: branch A — 2.000,00 (500,00 paid → 1.500,00 open) and
  // 3.000,00; branch B — 1.000,00. Due yesterday, unpaid: A 5.000,00,
  // B 700,00. Due tomorrow (never counted): A 9.999,00.
  const a1 = await fileDueOn('a1', '200000', at(0));
  expect((await post(h, h.agent, a1.fileId, { amount: '50000' })).status).toBe(201);
  await fileDueOn('a2', '300000', at(0));
  await fileDueOn('b1', '100000', at(0), { branchId: branchB });
  await fileDueOn('a3', '500000', at(-1), { status: 'OVERDUE' });
  await fileDueOn('b2', '70000', at(-1), { branchId: branchB, status: 'OVERDUE' });
  await fileDueOn('later', '999900', at(1));
  // Hukuki takip (threshold 91): A 100 days late, B 95; one at 90 that
  // crosses tomorrow night.
  await fileDueOn('l1', '120000', at(-100), { status: 'OVERDUE' });
  await fileDueOn('l2', '80000', at(-95), { branchId: branchB, status: 'OVERDUE' });
  await fileDueOn('l3', '60000', at(-90), { status: 'OVERDUE' });
}, 120_000);

afterAll(async () => {
  const customerIds = (await h.prisma.customer.findMany({ where: { branchId: { in: [h.branch.id, branchB] } }, select: { id: true } })).map((c) => c.id);
  await h.prisma.collectionTask.deleteMany({ where: { customerId: { in: customerIds } } });
  await h.close();
}, 60_000);

describe('Bugün vadesi gelen / Vadesi geçti — one digest per ACCOUNTING user per day', () => {
  it('each active ACCOUNTING user gets ONE of each, with correct totals across branches', async () => {
    await svc.runAccountingDailyDigests(today);

    for (const user of [h.accounting, acct2]) {
      const due = await notes(user.id, 'DUE_TODAY_SUMMARY');
      expect(due, user.id).toHaveLength(1);
      expect(due[0]?.link).toBe(STAFF_NOTIFICATION_LINKS.DUE_TODAY_SUMMARY);
      const p = due[0]?.payload as BranchSummaryPayload;
      expect(p.date).toBe(todayIso);
      expect(branchEntry(p, h.branch.id)).toMatchObject({ installmentCount: 2, fileCount: 2, totals: [{ currency: 'TRY', amount: '450000' }] });
      expect(branchEntry(p, branchB)).toMatchObject({ installmentCount: 1, fileCount: 1, totals: [{ currency: 'TRY', amount: '100000' }] });
      expectTotalsConsistent(p);
      expect(due[0]?.title).toMatch(/^Bugün vadesi gelen: \d+ taksit, \d+ dosya$/);
      expect(due[0]?.body).toContain(`${h.tag} Branch: 2 taksit, 4.500,00 ₺`);

      const late = await notes(user.id, 'OVERDUE_SUMMARY');
      expect(late, user.id).toHaveLength(1);
      expect(late[0]?.link).toBe('/overdue');
      const o = late[0]?.payload as BranchSummaryPayload;
      expect(o.date).toBe(yesterdayIso);
      expect(branchEntry(o, h.branch.id)).toMatchObject({ installmentCount: 1, fileCount: 1, totals: [{ currency: 'TRY', amount: '500000' }] });
      expect(branchEntry(o, branchB)).toMatchObject({ installmentCount: 1, fileCount: 1, totals: [{ currency: 'TRY', amount: '70000' }] });
      expectTotalsConsistent(o);
    }
  });

  it('no patient names in the text — counts, branch names and amounts only', async () => {
    const names = (await h.prisma.customer.findMany({ where: { branchId: h.branch.id }, select: { fullName: true } })).map((c) => c.fullName);
    const rows = [...(await notes(h.accounting.id, 'DUE_TODAY_SUMMARY')), ...(await notes(h.accounting.id, 'OVERDUE_SUMMARY'))];
    for (const r of rows) for (const n of names) expect(`${r.title} ${r.body}`).not.toContain(n);
  });

  it('an inactive ACCOUNTING user gets nothing; agents and branch managers get no summary', async () => {
    expect(await h.prisma.staffNotification.count({ where: { userId: acctOff.id } })).toBe(0);
    for (const user of [h.agent, h.manager, h.gm]) {
      expect(await h.prisma.staffNotification.count({ where: { userId: user.id, type: { in: ['DUE_TODAY_SUMMARY', 'OVERDUE_SUMMARY'] } } })).toBe(0);
    }
  });

  it('a re-run (retry, deploy day) sends nothing new', async () => {
    const again = await svc.runAccountingDailyDigests(today);
    expect(again).toMatchObject({ dueToday: 0, overdue: 0 });
    expect(await notes(h.accounting.id, 'DUE_TODAY_SUMMARY')).toHaveLength(1);
    expect(await notes(h.accounting.id, 'OVERDUE_SUMMARY')).toHaveLength(1);
  });

  it('nothing due → no digest', async () => {
    const empty = await svc.runAccountingDailyDigests({ year: 2099, month: 6, day: 15 });
    expect(empty).toMatchObject({ dueToday: 0, overdue: 0 });
    expect(await h.prisma.staffNotification.count({ where: { userId: h.accounting.id, type: { in: ['DUE_TODAY_SUMMARY', 'OVERDUE_SUMMARY'] } } })).toBe(2);
  });

  it('recipient roles are one constant — ACCOUNTING only (the GENERAL_MANAGER is not added yet)', () => {
    expect(svc.DIGEST_RECIPIENT_ROLES).toEqual(['ACCOUNTING']);
  });
});

describe('Hukuki takip eşiği aşıldı — ONE digest per ACCOUNTING user per night', () => {
  const ours = (p: LegalThresholdSummaryPayload) => p.files.filter((f) => Object.values(files).some((x) => x.fileId === f.fileId));

  it('lists the files that crossed, with file no, branch, days late and open balance', async () => {
    await svc.runLegalThresholdDigest(today, 91);
    const rows = await notes(h.accounting.id, 'LEGAL_THRESHOLD_SUMMARY');
    expect(rows).toHaveLength(1);
    expect(rows[0]?.link).toBe('/legal');
    const p = rows[0]?.payload as LegalThresholdSummaryPayload;
    expect(p.fileCount).toBe(p.files.length);
    const mine = ours(p);
    expect(mine.map((f) => f.fileId).sort()).toEqual([files['l1']?.fileId, files['l2']?.fileId].sort());
    const l1 = mine.find((f) => f.fileId === files['l1']?.fileId);
    expect(l1).toMatchObject({ branchId: h.branch.id, branchName: `${h.tag} Branch`, daysOverdue: 100, openBalance: '120000', currency: 'TRY' });
    expect(mine.find((f) => f.fileId === files['l2']?.fileId)).toMatchObject({ branchId: branchB, daysOverdue: 95, openBalance: '80000' });
    expect(rows[0]?.body).toContain(`${l1?.fileNo} · ${h.tag} Branch · 100 gün · 1.200,00 ₺`);
    expect(await notes(acct2.id, 'LEGAL_THRESHOLD_SUMMARY')).toHaveLength(1);
    expect(await h.prisma.staffNotification.count({ where: { userId: acctOff.id } })).toBe(0);
  });

  it('never one notification per file for ACCOUNTING, and a re-run the same night adds nothing', async () => {
    await svc.notifyLegalThreshold(today, 91); // the per-file notice for agents / managers
    await svc.runLegalThresholdDigest(today, 91);
    expect(await notes(h.accounting.id, 'LEGAL_THRESHOLD')).toHaveLength(0);
    expect(await notes(h.accounting.id, 'LEGAL_THRESHOLD_SUMMARY')).toHaveLength(1);
  });

  it('the next night: only the newly crossed file, never the ones already reported', async () => {
    await svc.runLegalThresholdDigest(shift(1), 91);
    const rows = await notes(h.accounting.id, 'LEGAL_THRESHOLD_SUMMARY');
    expect(rows).toHaveLength(2);
    const second = rows[1]?.payload as LegalThresholdSummaryPayload;
    expect(ours(second).map((f) => f.fileId)).toEqual([files['l3']?.fileId]);
    expect(ours(second)[0]?.daysOverdue).toBe(91);
  });
});

describe('Görev gecikti — reaches an ACCOUNTING task owner (unchanged)', () => {
  it('an overdue task owned by Muhasebe produces its TASK_OVERDUE digest', async () => {
    const f = files['a2'];
    if (!f) throw new Error('fixture');
    const file = await h.prisma.receivableFile.findUniqueOrThrow({ where: { id: f.fileId }, select: { customerId: true } });
    await h.prisma.collectionTask.create({ data: { customerId: file.customerId, fileId: f.fileId, type: 'OTHER', dueDate: at(-2), ownerId: h.accounting.id } });
    await svc.runTaskOverdueDigest(today);
    const rows = await notes(h.accounting.id, 'TASK_OVERDUE');
    expect(rows).toHaveLength(1);
    expect(rows[0]?.payload).toMatchObject({ date: todayIso, taskCount: 1 });
  });
});

describe('agent and branch-manager digests unchanged; unassigned files reach the manager once (Part C)', () => {
  it('Bugün vadesi gelen / Vadesi geçti for an unassigned file: in the branch manager’s single digest', async () => {
    await fileDueOn('u-today', '40000', at(0), { unassigned: true });
    await fileDueOn('u-late', '30000', at(-1), { unassigned: true, status: 'OVERDUE' });

    await svc.runDailyDueReminder(today);
    await svc.runOverdueDigest(today);
    await svc.runDailyDueReminder(today);
    await svc.runOverdueDigest(today);

    const due = await notes(h.manager.id, 'DAILY_DUE_REMINDER');
    expect(due).toHaveLength(1);
    // Branch A today: 1.500,00 + 3.000,00 + 400,00 (unassigned).
    expect(due[0]?.payload).toMatchObject({ scope: 'BRANCH', branchId: h.branch.id, installmentCount: 3, unassignedPatientCount: 1, totals: [{ currency: 'TRY', amount: '490000' }] });
    const late = await notes(h.manager.id, 'OVERDUE_DIGEST');
    expect(late).toHaveLength(1);
    expect(late[0]?.payload).toMatchObject({ scope: 'BRANCH', fileCount: 2, installmentCount: 2, totals: [{ currency: 'TRY', amount: '530000' }] });

    // The agent: only their own branch-A files, as before.
    const agentDue = await notes(h.agent.id, 'DAILY_DUE_REMINDER');
    expect(agentDue).toHaveLength(1);
    expect(agentDue[0]?.payload).toMatchObject({ scope: 'AGENT', installmentCount: 2, totals: [{ currency: 'TRY', amount: '450000' }] });
    // Accounting gets the branch digests of nobody.
    expect(await notes(h.accounting.id, 'DAILY_DUE_REMINDER')).toHaveLength(0);
    expect(await notes(h.accounting.id, 'OVERDUE_DIGEST')).toHaveLength(0);
  });
});
