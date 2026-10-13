import { describe, expect, it } from 'vitest';

import { buildDailyDueDigests, dailyDueMessage, type DigestStaffMember, type DueTodayInstallment } from '../src/staffNotification/dailyDue.js';

const TODAY = { year: 2026, month: 10, day: 12 };
const TL = (lira: number): bigint => BigInt(lira) * 100n;

const BR_A = '00000000-0000-4000-8000-00000000000a';
const BR_B = '00000000-0000-4000-8000-00000000000b';

const staff: DigestStaffMember[] = [
  { id: 'agent-1', role: 'COLLECTION_AGENT', branchId: BR_A },
  { id: 'agent-2', role: 'COLLECTION_AGENT', branchId: BR_A },
  { id: 'agent-b', role: 'COLLECTION_AGENT', branchId: BR_B },
  { id: 'manager-a', role: 'BRANCH_MANAGER', branchId: BR_A },
  { id: 'manager-a2', role: 'BRANCH_MANAGER', branchId: BR_A },
  { id: 'manager-b', role: 'BRANCH_MANAGER', branchId: BR_B },
  { id: 'gm', role: 'GENERAL_MANAGER', branchId: null },
  { id: 'acct', role: 'ACCOUNTING', branchId: null },
];

let seq = 0;
const inst = (customerId: string, branchId: string, assignedUserId: string | null, lira: number, currency = 'TRY'): DueTodayInstallment => ({
  installmentId: `i${++seq}`,
  customerId,
  branchId,
  assignedUserId,
  currency,
  remaining: TL(lira),
});

const byUser = (digests: ReturnType<typeof buildDailyDueDigests>) => new Map(digests.map((d) => [d.userId, d]));

describe('buildDailyDueDigests — who hears what (§13.1)', () => {
  const installments = [
    inst('c1', BR_A, 'agent-1', 10_000),
    inst('c1', BR_A, 'agent-1', 5_000), // same patient, second file/installment
    inst('c2', BR_A, 'agent-1', 30_000),
    inst('c3', BR_A, 'agent-2', 7_500),
    inst('c4', BR_A, null, 2_000), // unassigned
    inst('c5', BR_A, 'agent-b', 1_000), // assigned to another branch's agent: not on agent-b's screen
    inst('c6', BR_A, 'manager-a', 3_000), // assigned to a manager
  ];
  const d = byUser(buildDailyDueDigests({ today: TODAY, installments, staff }));

  it('an agent: distinct patients and the open total of their own files', () => {
    expect(d.get('agent-1')?.payload).toEqual({
      date: '2026-10-12',
      scope: 'AGENT',
      branchId: BR_A,
      patientCount: 2,
      installmentCount: 3,
      unassignedPatientCount: 0,
      totals: [{ currency: 'TRY', amount: TL(45_000).toString() }],
    });
    expect(d.get('agent-1')?.body).toBe('Bugün vadesi gelen 2 hastanız var. Toplam beklenen tahsilat: 45.000,00 ₺.');
    expect(d.get('agent-1')?.title).toBe('Bugün Vadesi Gelenler');
    expect(d.get('agent-2')?.payload).toMatchObject({ patientCount: 1, totals: [{ currency: 'TRY', amount: TL(7_500).toString() }] });
  });

  it('a file assigned to an agent of another branch is not in that agent’s count', () => {
    expect(d.has('agent-b')).toBe(false);
  });

  it('every branch manager gets the whole branch, with the patients no agent of the branch was told about', () => {
    for (const id of ['manager-a', 'manager-a2']) {
      expect(d.get(id)?.payload).toEqual({
        date: '2026-10-12',
        scope: 'BRANCH',
        branchId: BR_A,
        patientCount: 6,
        installmentCount: 7,
        unassignedPatientCount: 3, // c4 unassigned, c5 foreign agent, c6 a manager
        totals: [{ currency: 'TRY', amount: TL(58_500).toString() }],
      });
    }
    expect(d.get('manager-a')?.body).toBe(
      'Şubenizde bugün vadesi gelen 6 hasta var. Toplam beklenen tahsilat: 58.500,00 ₺. 3 hastanın sorumlu tahsilat uzmanı yok.',
    );
  });

  it('nobody with nothing due, and no one outside the two roles', () => {
    expect(d.has('manager-b')).toBe(false);
    expect(d.has('gm')).toBe(false);
    expect(d.has('acct')).toBe(false);
    expect([...d.keys()].sort()).toEqual(['agent-1', 'agent-2', 'manager-a', 'manager-a2']);
  });
});

describe('buildDailyDueDigests — edge cases', () => {
  it('nothing due: no notifications at all', () => {
    expect(buildDailyDueDigests({ today: TODAY, installments: [], staff })).toEqual([]);
  });

  it('already-settled rows (nothing open) are ignored', () => {
    const digests = buildDailyDueDigests({ today: TODAY, installments: [{ ...inst('c1', BR_A, 'agent-1', 0) }], staff });
    expect(digests).toEqual([]);
  });

  it('an inactive or unknown assignee counts as unassigned for the manager and is not notified', () => {
    const digests = byUser(buildDailyDueDigests({ today: TODAY, installments: [inst('c1', BR_A, 'gone-agent', 1_000)], staff }));
    expect(digests.has('gone-agent')).toBe(false);
    expect(digests.get('manager-a')?.payload.unassignedPatientCount).toBe(1);
  });

  it('money is summed per currency, never across currencies', () => {
    const digests = byUser(
      buildDailyDueDigests({ today: TODAY, installments: [inst('c1', BR_A, 'agent-1', 1_000, 'TRY'), inst('c2', BR_A, 'agent-1', 200, 'EUR')], staff }),
    );
    expect(digests.get('agent-1')?.payload.totals).toEqual([
      { currency: 'EUR', amount: TL(200).toString() },
      { currency: 'TRY', amount: TL(1_000).toString() },
    ]);
    expect(digests.get('agent-1')?.body).toBe('Bugün vadesi gelen 2 hastanız var. Toplam beklenen tahsilat: 200,00 € + 1.000,00 ₺.');
  });

  it('kuruş are kept exactly (bigint), never rounded', () => {
    const digests = buildDailyDueDigests({
      today: TODAY,
      installments: [{ ...inst('c1', BR_A, 'agent-1', 0), remaining: 4_500_001n }],
      staff,
    });
    expect(digests.find((x) => x.userId === 'agent-1')?.body).toContain('45.000,01 ₺');
  });

  it('output order is deterministic', () => {
    const rows = [inst('c1', BR_A, 'agent-2', 1), inst('c2', BR_A, 'agent-1', 1)];
    const ids = buildDailyDueDigests({ today: TODAY, installments: rows, staff }).map((x) => x.userId);
    expect(ids).toEqual([...ids].sort());
  });
});

describe('dailyDueMessage', () => {
  it('omits the unassigned sentence when every patient has an agent', () => {
    expect(
      dailyDueMessage({ date: '2026-10-12', scope: 'BRANCH', branchId: BR_A, patientCount: 1200, installmentCount: 1300, unassignedPatientCount: 0, totals: [{ currency: 'TRY', amount: '123456789' }] }),
    ).toBe('Şubenizde bugün vadesi gelen 1.200 hasta var. Toplam beklenen tahsilat: 1.234.567,89 ₺.');
  });
});
