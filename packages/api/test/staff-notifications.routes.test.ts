import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createActiveFile, post, setupHarness, type Harness } from './support/moneyHarness.js';

// §39 the header bell: the 08:30 daily due reminder (runDailyDueReminder,
// the sweep queue's daily-due-reminder job) and the caller's own inbox.
// Real Postgres; the harness branch is this suite's own, so its counts are
// exact even though the job runs over the whole test database.
let h: Harness;
let today: { year: number; month: number; day: number };
let run: typeof import('../src/services/staffNotification.service.js').runDailyDueReminder;

type Notification = { id: string; type: string; body: string; link: string; readAt: string | null; payload: Record<string, unknown> };
type Inbox = { items: Notification[]; unreadCount: number };

beforeAll(async () => {
  h = await setupHarness('BELL');
  const { istanbulDate } = await import('../src/services/localDate.util.js');
  ({ runDailyDueReminder: run } = await import('../src/services/staffNotification.service.js'));
  today = istanbulDate(new Date());

  // Two of the agent's patients due today (one partly paid already), one
  // due tomorrow (not counted).
  const dueToday = async (total: string) =>
    createActiveFile(h, total, { planType: 'CUSTOM', count: 1, intervalType: 'MONTHLY', firstDueDate: today, customLines: [{ dueDate: today, amount: total }] });
  const a = await dueToday('2000000');
  expect((await post(h, h.agent, a.fileId, { amount: '500000' })).status).toBe(201);
  await h.freshCustomer();
  await dueToday('3000000');
  await h.freshCustomer();
  const tomorrow = new Date(Date.UTC(today.year, today.month - 1, today.day + 1));
  const t = { year: tomorrow.getUTCFullYear(), month: tomorrow.getUTCMonth() + 1, day: tomorrow.getUTCDate() };
  await createActiveFile(h, '999900', { planType: 'CUSTOM', count: 1, intervalType: 'MONTHLY', firstDueDate: t, customLines: [{ dueDate: t, amount: '999900' }] });
}, 60_000);

afterAll(async () => {
  await h.close(); // users are deleted, their notifications with them
}, 60_000);

const inbox = async (actor: Harness['agent']): Promise<Inbox> => {
  const res = await h.call(actor, 'GET', '/notifications');
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as unknown as Inbox;
};

describe('daily due reminder', () => {
  it('the agent hears about their own patients due today; the branch manager about the branch', async () => {
    await run(today);
    const iso = `${today.year}-${String(today.month).padStart(2, '0')}-${String(today.day).padStart(2, '0')}`;

    const mine = await inbox(h.agent);
    expect(mine.unreadCount).toBe(1);
    expect(mine.items[0]).toMatchObject({
      type: 'DAILY_DUE_REMINDER',
      link: '/#banko',
      readAt: null,
      body: 'Bugün vadesi gelen 2 hastanız var. Toplam beklenen tahsilat: 45.000,00 ₺.', // 15.000 + 30.000 still open
      payload: { date: iso, scope: 'AGENT', branchId: h.branch.id, patientCount: 2, installmentCount: 2, totals: [{ currency: 'TRY', amount: '4500000' }] },
    });

    const branch = await inbox(h.manager);
    expect(branch.items[0]).toMatchObject({
      payload: { scope: 'BRANCH', branchId: h.branch.id, patientCount: 2, unassignedPatientCount: 0, totals: [{ currency: 'TRY', amount: '4500000' }] },
    });

    // Accounting has no branch digest.
    expect((await inbox(h.accounting)).items).toEqual([]);
  });

  it('running again (a retry, a second worker) notifies nobody twice', async () => {
    await run(today);
    expect((await inbox(h.agent)).items).toHaveLength(1);
    expect(await h.prisma.staffNotification.count({ where: { userId: h.manager.id } })).toBe(1);
  });
});

describe('the inbox', () => {
  it('marking read: own notification only, idempotent, unread count follows', async () => {
    const [n] = (await inbox(h.agent)).items;
    expect((await h.call(h.manager, 'POST', `/notifications/${n!.id}/read`)).status).toBe(404); // someone else's

    const first = await h.call(h.agent, 'POST', `/notifications/${n!.id}/read`);
    expect(first.status).toBe(200);
    const readAt = first.body['readAt'] as string;
    expect(readAt).not.toBeNull();
    const again = await h.call(h.agent, 'POST', `/notifications/${n!.id}/read`);
    expect(again.body['readAt']).toBe(readAt); // the first read time is kept
    expect((await inbox(h.agent)).unreadCount).toBe(0);
    expect((await inbox(h.manager)).unreadCount).toBe(1);
  });

  it('read-all clears only the caller’s own', async () => {
    const res = await h.call(h.manager, 'POST', '/notifications/read-all');
    expect(res.status).toBe(200);
    expect(res.body['updated']).toBe(1);
    expect((await inbox(h.manager)).unreadCount).toBe(0);
  });

  it('validates the query and requires a session', async () => {
    expect((await h.call(h.agent, 'GET', '/notifications?limit=500')).status).toBe(400);
    expect((await h.call(h.agent, 'GET', '/notifications?userId=someone')).status).toBe(400);
    expect((await fetch(`${h.baseUrl}/notifications`)).status).toBe(401);
  });
});
