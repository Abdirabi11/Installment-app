import { formatCount, formatMinorUnits, STAFF_NOTIFICATION_TYPE_LABELS, type DailyDueReminderPayload } from '@alacak-takip/shared';

import type { LocalDate } from '../schedule/localDate.js';

// Günlük vade hatırlatması (client, 2026-10) — 08:30 İstanbul (client 2026-11-02). Pure: the
// caller injects today's open installments (effective due date = today,
// §8.1) and the active staff; this decides who is told what.
//
// Scope is §13.1's, the same as the Banko Ekranı the notification links to:
//   - a COLLECTION_AGENT hears about the files assigned to them in their
//     own branch (an agent's scope is branch AND assignee — a file assigned
//     to them in another branch is not on their screen, so not in their
//     count);
//   - every BRANCH_MANAGER of a branch hears the branch's totals, including
//     patients no agent of that branch was told about (unassigned, or
//     assigned to someone who is not an active agent there);
//   - nobody else, and nobody with nothing due — an empty reminder is
//     noise.
// Patients are distinct customers; amounts are what is still open, summed
// per currency (never across currencies).

export type DueTodayInstallment = {
  readonly installmentId: string;
  readonly customerId: string;
  readonly branchId: string;
  readonly assignedUserId: string | null;
  readonly currency: string;
  readonly remaining: bigint; // minor units still open
};

export type DigestStaffMember = {
  readonly id: string;
  readonly role: 'COLLECTION_AGENT' | 'BRANCH_MANAGER' | 'ACCOUNTING' | 'GENERAL_MANAGER' | 'SYSTEM_ADMIN';
  readonly branchId: string | null;
};

export type DailyDueDigest = {
  readonly userId: string;
  readonly title: string;
  readonly body: string;
  readonly payload: DailyDueReminderPayload;
};

const isoDay = (d: LocalDate): string => `${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`;

type Tally = { customers: Set<string>; installments: number; totals: Map<string, bigint> };

const tally = (rows: readonly DueTodayInstallment[]): Tally => {
  const t: Tally = { customers: new Set(), installments: 0, totals: new Map() };
  for (const r of rows) {
    t.customers.add(r.customerId);
    t.installments += 1;
    t.totals.set(r.currency, (t.totals.get(r.currency) ?? 0n) + r.remaining);
  }
  return t;
};

const totalsOf = (t: Tally): DailyDueReminderPayload['totals'] =>
  [...t.totals.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([currency, amount]) => ({ currency, amount: amount.toString() }));

const totalsText = (totals: DailyDueReminderPayload['totals']): string =>
  totals.map((x) => formatMinorUnits(x.amount, x.currency)).join(' + ');

export const dailyDueMessage = (payload: DailyDueReminderPayload): string => {
  const patients = formatCount(payload.patientCount);
  const expected = `Toplam beklenen tahsilat: ${totalsText(payload.totals)}.`;
  if (payload.scope === 'AGENT') {
    return `Bugün vadesi gelen ${patients} hastanız var. ${expected}`;
  }
  const unassigned =
    payload.unassignedPatientCount > 0 ? ` ${formatCount(payload.unassignedPatientCount)} hastanın sorumlu tahsilat uzmanı yok.` : '';
  return `Şubenizde bugün vadesi gelen ${patients} hasta var. ${expected}${unassigned}`;
};

export const buildDailyDueDigests = (input: {
  readonly today: LocalDate;
  readonly installments: readonly DueTodayInstallment[];
  readonly staff: readonly DigestStaffMember[];
}): DailyDueDigest[] => {
  const date = isoDay(input.today);
  const open = input.installments.filter((i) => i.remaining > 0n);
  const agentById = new Map(
    input.staff.filter((s) => s.role === 'COLLECTION_AGENT' && s.branchId !== null).map((s) => [s.id, s.branchId as string]),
  );
  const remindedByAgent = (i: DueTodayInstallment): boolean =>
    i.assignedUserId !== null && agentById.get(i.assignedUserId) === i.branchId;

  const digests: DailyDueDigest[] = [];
  const make = (userId: string, payload: DailyDueReminderPayload): void => {
    digests.push({ userId, title: STAFF_NOTIFICATION_TYPE_LABELS.DAILY_DUE_REMINDER, body: dailyDueMessage(payload), payload });
  };

  // Agents: their own files in their own branch.
  const byAgent = new Map<string, DueTodayInstallment[]>();
  for (const i of open) {
    if (!remindedByAgent(i)) continue;
    const list = byAgent.get(i.assignedUserId as string) ?? [];
    list.push(i);
    byAgent.set(i.assignedUserId as string, list);
  }
  for (const [agentId, rows] of byAgent) {
    const t = tally(rows);
    make(agentId, {
      date,
      scope: 'AGENT',
      branchId: agentById.get(agentId) as string,
      patientCount: t.customers.size,
      installmentCount: t.installments,
      unassignedPatientCount: 0,
      totals: totalsOf(t),
    });
  }

  // Branch managers: the whole branch.
  const byBranch = new Map<string, DueTodayInstallment[]>();
  for (const i of open) {
    const list = byBranch.get(i.branchId) ?? [];
    list.push(i);
    byBranch.set(i.branchId, list);
  }
  for (const manager of input.staff) {
    if (manager.role !== 'BRANCH_MANAGER' || manager.branchId === null) continue;
    const rows = byBranch.get(manager.branchId);
    if (!rows) continue;
    const t = tally(rows);
    make(manager.id, {
      date,
      scope: 'BRANCH',
      branchId: manager.branchId,
      patientCount: t.customers.size,
      installmentCount: t.installments,
      unassignedPatientCount: new Set(rows.filter((i) => !remindedByAgent(i)).map((i) => i.customerId)).size,
      totals: totalsOf(t),
    });
  }

  return digests.sort((a, b) => a.userId.localeCompare(b.userId));
};
