import {
  buildDailyDueDigests,
  dueTodaySummaryDigest,
  legalThresholdSummaryDigest,
  overdueSummaryDigest,
  type DigestStaffMember,
  type DueTodayInstallment,
  type LocalDate,
  type SummaryInstallment,
} from '@alacak-takip/domain';
import {
  formatMinorUnits,
  type LegalThresholdSummaryFile,
  parseStaffNotificationPayload,
  STAFF_NOTIFICATION_LINKS,
  type StaffNotificationDto,
  type StaffNotificationListDto,
  type StaffNotificationListQuery,
} from '@alacak-takip/shared';
import { Prisma, Role, type StaffNotification } from '@prisma/client';
import { z } from 'zod';

import { prisma } from '../db.js';
import { emitToUser } from '../realtime/emitter.js';
import type { AuthContext } from '../security/authContext.js';
import { NotFoundError } from '../security/errors.js';
import { fileScopeFilter } from './file.service.js';
import { localDateToJsDate } from './localDate.util.js';
import { decimalToMinorUnits } from './money.util.js';

// §39 in-app staff notifications — the header bell. Not §17's customer
// messages (notification.service.ts): nothing here leaves the system, every
// row belongs to exactly one user, and a user only ever reads their own.

export const toStaffNotificationDto = (n: StaffNotification): StaffNotificationDto => ({
  id: n.id,
  type: n.type,
  title: n.title,
  body: n.body,
  link: n.link,
  payload: parseStaffNotificationPayload(n.type, n.payload),
  readAt: n.readAt?.toISOString() ?? null,
  createdAt: n.createdAt.toISOString(),
});

// ══════════ Daily due reminder — 08:30 İstanbul (sweep queue) ══════════
// Today's open installments by effective due date (§8.1: a carried
// remainder is owed on the date it moved to), on the plan in force of an
// ACTIVE file — exactly what the Banko Ekranı's "Bugün" tab lists.
const dueTodayRowSchema = z.object({
  installmentId: z.string().uuid(),
  customerId: z.string().uuid(),
  branchId: z.string().uuid(),
  assignedUserId: z.string().uuid().nullable(),
  currency: z.string(),
  remaining: z.instanceof(Prisma.Decimal),
});

const readDueToday = async (today: LocalDate): Promise<DueTodayInstallment[]> => {
  const day = localDateToJsDate(today).toISOString().slice(0, 10);
  const rows = await prisma.$queryRaw`
    SELECT
      i.id AS "installmentId",
      f."customerId" AS "customerId",
      f."branchId" AS "branchId",
      f."assignedUserId" AS "assignedUserId",
      f.currency AS currency,
      (i.amount - i."paidAmount") AS remaining
    FROM "Installment" i
    JOIN "InstallmentPlan" p ON p.id = i."planId" AND p.status = 'ACTIVE'
    JOIN "ReceivableFile" f ON f.id = p."fileId" AND f.status = 'ACTIVE'
    WHERE i.status <> 'CANCELLED'
      AND i.amount > i."paidAmount"
      AND COALESCE(i."carriedDueDate", i."dueDate") = ${day}::date
  `;
  return z
    .array(dueTodayRowSchema)
    .parse(rows)
    .map((r) => ({ ...r, remaining: decimalToMinorUnits(r.remaining) }));
};

export type DailyDueReminderResult = { recipients: number; created: number };

// Safe to re-run or retry: one row per (day, user) by dedupeKey, inserted
// with skipDuplicates, and only newly inserted rows are pushed over the
// socket — a retry after a crash never notifies anyone twice.
export const runDailyDueReminder = async (today: LocalDate): Promise<DailyDueReminderResult> => {
  const [installments, staff] = await Promise.all([
    readDueToday(today),
    prisma.user.findMany({
      where: { isActive: true, role: { in: [Role.COLLECTION_AGENT, Role.BRANCH_MANAGER] } },
      select: { id: true, role: true, branchId: true },
    }),
  ]);
  const digests = buildDailyDueDigests({ today, installments, staff: staff satisfies DigestStaffMember[] });
  if (digests.length === 0) return { recipients: 0, created: 0 };

  const created = await prisma.staffNotification.createManyAndReturn({
    data: digests.map((d) => ({
      userId: d.userId,
      type: 'DAILY_DUE_REMINDER' as const,
      title: d.title,
      body: d.body,
      link: STAFF_NOTIFICATION_LINKS.DAILY_DUE_REMINDER,
      payload: d.payload,
      dedupeKey: `daily-due-${d.payload.date}-${d.userId}`,
    })),
    skipDuplicates: true,
  });
  for (const n of created) {
    emitToUser(n.userId, 'notification:new', toStaffNotificationDto(n));
  }
  return { recipients: digests.length, created: created.length };
};

// ══════════ The caller's own inbox ══════════
export const listStaffNotifications = async (auth: AuthContext, query: StaffNotificationListQuery): Promise<StaffNotificationListDto> => {
  const [items, unreadCount] = await Promise.all([
    prisma.staffNotification.findMany({
      where: { userId: auth.userId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit,
    }),
    prisma.staffNotification.count({ where: { userId: auth.userId, readAt: null } }),
  ]);
  return { items: items.map(toStaffNotificationDto), unreadCount };
};

// Marking read is naturally idempotent (the first readAt is kept), and only
// ever touches the caller's own row — someone else's id is "not found".
export const markStaffNotificationRead = async (auth: AuthContext, id: string, now: Date): Promise<StaffNotificationDto> => {
  await prisma.staffNotification.updateMany({ where: { id, userId: auth.userId, readAt: null }, data: { readAt: now } });
  const row = await prisma.staffNotification.findFirst({ where: { id, userId: auth.userId } });
  if (!row) throw new NotFoundError('Notification not found');
  return toStaffNotificationDto(row);
};

export const markAllStaffNotificationsRead = async (auth: AuthContext, now: Date): Promise<{ updated: number }> => {
  const { count } = await prisma.staffNotification.updateMany({ where: { userId: auth.userId, readAt: null }, data: { readAt: now } });
  return { updated: count };
};

// ══════════ §39 — the rest of the list ══════════
// "Sistem aşağıdaki durumlarda kullanıcıya bildirim üretmelidir": besides
// Vade bugün (the 08:30 digest above) and Yapılandırma onayı bekliyor
// (change requests, changeRequest.service), these. Each row has a dedupe
// key, inserted with skipDuplicates, and only new rows are pushed over the
// socket — a re-run or retry notifies nobody twice. No patient names.

type NewNotification = Prisma.StaffNotificationCreateManyInput;

const insertAndPush = async (rows: NewNotification[]): Promise<number> => {
  if (rows.length === 0) return 0;
  const created = await prisma.staffNotification.createManyAndReturn({ data: rows, skipDuplicates: true });
  for (const n of created) emitToUser(n.userId, 'notification:new', toStaffNotificationDto(n));
  return created.length;
};

const isoDay = (d: LocalDate): string => `${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`;

// Branch managers (active) per branch — who hears about the branch's files.
const managersByBranch = async (branchIds: string[]): Promise<Map<string, string[]>> => {
  const managers = await prisma.user.findMany({
    where: { isActive: true, role: Role.BRANCH_MANAGER, branchId: { in: branchIds } },
    select: { id: true, branchId: true },
  });
  const map = new Map<string, string[]>();
  for (const m of managers) if (m.branchId) map.set(m.branchId, [...(map.get(m.branchId) ?? []), m.id]);
  return map;
};

// "Vade geçti" (08:30): the installments that fell overdue yesterday — owed
// on yesterday's effective due date (§8.1) and still open, ACTIVE files and
// plans. One digest per assigned agent (their files) and per branch manager
// (their branch).
const overdueRowSchema = z.object({
  fileId: z.string().uuid(),
  branchId: z.string().uuid(),
  assignedUserId: z.string().uuid().nullable(),
  currency: z.string(),
  remaining: z.instanceof(Prisma.Decimal),
});

export const runOverdueDigest = async (today: LocalDate): Promise<number> => {
  const yesterday = new Date(Date.UTC(today.year, today.month - 1, today.day - 1));
  const day = yesterday.toISOString().slice(0, 10);
  const rows = z.array(overdueRowSchema).parse(
    await prisma.$queryRaw`
      SELECT f.id AS "fileId", f."branchId", f."assignedUserId", f.currency, (i.amount - i."paidAmount") AS remaining
      FROM "Installment" i
      JOIN "InstallmentPlan" p ON p.id = i."planId" AND p.status = 'ACTIVE'
      JOIN "ReceivableFile" f ON f.id = p."fileId" AND f.status = 'ACTIVE'
      WHERE i.status <> 'CANCELLED' AND i.amount > i."paidAmount"
        AND COALESCE(i."carriedDueDate", i."dueDate") = ${day}::date
    `,
  );
  if (rows.length === 0) return 0;
  type Acc = { scope: 'AGENT' | 'BRANCH'; branchId: string; files: Set<string>; installments: number; totals: Map<string, bigint> };
  const byUser = new Map<string, Acc>();
  const add = (userId: string, scope: Acc['scope'], r: z.infer<typeof overdueRowSchema>): void => {
    const acc = byUser.get(userId) ?? { scope, branchId: r.branchId, files: new Set<string>(), installments: 0, totals: new Map<string, bigint>() };
    acc.files.add(r.fileId);
    acc.installments += 1;
    acc.totals.set(r.currency, (acc.totals.get(r.currency) ?? 0n) + decimalToMinorUnits(r.remaining));
    byUser.set(userId, acc);
  };
  const managers = await managersByBranch([...new Set(rows.map((r) => r.branchId))]);
  for (const r of rows) {
    if (r.assignedUserId) add(r.assignedUserId, 'AGENT', r);
    for (const m of managers.get(r.branchId) ?? []) if (m !== r.assignedUserId) add(m, 'BRANCH', r);
  }
  return insertAndPush(
    [...byUser].map(([userId, acc]) => ({
      userId,
      type: 'OVERDUE_DIGEST' as const,
      title: `Vadesi geçti: ${acc.installments} taksit, ${acc.files.size} dosya`,
      body: acc.scope === 'BRANCH' ? 'Şubenizde dün vadesi gelen ve ödenmeyen taksitler.' : 'Dosyalarınızda dün vadesi gelen ve ödenmeyen taksitler.',
      link: STAFF_NOTIFICATION_LINKS.OVERDUE_DIGEST,
      payload: {
        date: day,
        scope: acc.scope,
        branchId: acc.branchId,
        installmentCount: acc.installments,
        fileCount: acc.files.size,
        totals: [...acc.totals].map(([currency, amount]) => ({ currency, amount: amount.toString() })),
      },
      dedupeKey: `overdue-digest-${day}-${userId}`,
    })),
  );
};

// "Ödeme sözü bugün" (08:30): each PENDING promise due today, to its owner.
export const runPromiseDueToday = async (today: LocalDate): Promise<number> => {
  const day = isoDay(today);
  const promises = await prisma.paymentPromise.findMany({
    where: { status: 'PENDING', promisedAt: localDateToJsDate(today), customer: { deletedAt: null } },
  });
  const owners = new Set((await prisma.user.findMany({ where: { id: { in: promises.map((p) => p.ownerId) }, isActive: true }, select: { id: true } })).map((u) => u.id));
  return insertAndPush(
    promises
      .filter((p) => owners.has(p.ownerId))
      .map((p) => ({
        userId: p.ownerId,
        type: 'PROMISE_DUE_TODAY' as const,
        title: 'Ödeme sözü bugün',
        body: `${formatMinorUnits(decimalToMinorUnits(p.amount), p.currency)} tutarındaki ödeme sözünün tarihi bugün.`,
        link: `/customers/${p.customerId}?tab=promises`,
        payload: { promiseId: p.id, customerId: p.customerId, fileId: p.fileId, promisedAt: day, amount: decimalToMinorUnits(p.amount).toString(), currency: p.currency },
        dedupeKey: `promise-today-${p.id}-${day}`,
      })),
  );
};

// "Ödeme sözü tutulmadı": called by the promise evaluation when it judges a
// promise BROKEN (after the promised day ended, §23) — to its owner.
export const notifyPromiseBroken = async (promise: {
  id: string;
  ownerId: string;
  customerId: string;
  fileId: string | null;
  promisedAt: Date;
  amount: Prisma.Decimal;
  currency: string;
}): Promise<number> =>
  insertAndPush([
    {
      userId: promise.ownerId,
      type: 'PROMISE_BROKEN',
      title: 'Ödeme sözü tutulmadı',
      body: `${promise.promisedAt.toISOString().slice(0, 10).split('-').reverse().join('.')} tarihli ödeme sözü karşılanmadı.`,
      link: `/customers/${promise.customerId}?tab=promises`,
      payload: {
        promiseId: promise.id,
        customerId: promise.customerId,
        fileId: promise.fileId,
        promisedAt: promise.promisedAt.toISOString().slice(0, 10),
        amount: decimalToMinorUnits(promise.amount).toString(),
        currency: promise.currency,
      },
      dedupeKey: `promise-broken-${promise.id}`,
    },
  ]);

// "Görev gecikti" (08:30): one digest per owner of the open tasks past their
// date.
export const runTaskOverdueDigest = async (today: LocalDate): Promise<number> => {
  const day = isoDay(today);
  const groups = await prisma.collectionTask.groupBy({
    by: ['ownerId'],
    where: { status: { in: ['OPEN', 'IN_PROGRESS'] }, dueDate: { lt: localDateToJsDate(today) } },
    _count: { _all: true },
    _min: { dueDate: true },
  });
  const active = new Set((await prisma.user.findMany({ where: { id: { in: groups.map((g) => g.ownerId) }, isActive: true }, select: { id: true } })).map((u) => u.id));
  return insertAndPush(
    groups
      .filter((g) => active.has(g.ownerId) && g._min.dueDate !== null)
      .map((g) => ({
        userId: g.ownerId,
        type: 'TASK_OVERDUE' as const,
        title: `Görev gecikti: ${g._count._all} görev`,
        body: 'Tarihi geçmiş açık görevleriniz var.',
        link: STAFF_NOTIFICATION_LINKS.TASK_OVERDUE,
        payload: { date: day, taskCount: g._count._all, oldestDueDate: (g._min.dueDate as Date).toISOString().slice(0, 10) },
        dedupeKey: `task-overdue-${day}-${g.ownerId}`,
      })),
  );
};

// "Hukuki takip eşiği aşıldı" (with the 00:15 task pass): an ACTIVE file
// whose most overdue installment has reached the last §20 class (the
// hukuki takip eşiği, Sistem Ayarları) — once per file and plan version, to
// the assigned agent and the branch managers.
const legalRowSchema = z.object({
  fileId: z.string().uuid(),
  planId: z.string().uuid(),
  fileNo: z.string(),
  branchId: z.string().uuid(),
  assignedUserId: z.string().uuid().nullable(),
  maxDays: z.number().int(),
});

export const notifyLegalThreshold = async (today: LocalDate, thresholdDays: number): Promise<number> => {
  const day = isoDay(today);
  const rows = z.array(legalRowSchema).parse(
    await prisma.$queryRaw`
      SELECT f.id AS "fileId", p.id AS "planId", f."fileNo", f."branchId", f."assignedUserId",
        MAX(${day}::date - COALESCE(i."carriedDueDate", i."dueDate"))::int AS "maxDays"
      FROM "Installment" i
      JOIN "InstallmentPlan" p ON p.id = i."planId" AND p.status = 'ACTIVE'
      JOIN "ReceivableFile" f ON f.id = p."fileId" AND f.status = 'ACTIVE'
      WHERE i.status IN ('OVERDUE', 'PARTIAL_OVERDUE')
      GROUP BY f.id, p.id
      HAVING MAX(${day}::date - COALESCE(i."carriedDueDate", i."dueDate")) >= ${thresholdDays}
    `,
  );
  if (rows.length === 0) return 0;
  const managers = await managersByBranch([...new Set(rows.map((r) => r.branchId))]);
  const out: NewNotification[] = [];
  for (const r of rows) {
    const recipients = new Set([...(r.assignedUserId ? [r.assignedUserId] : []), ...(managers.get(r.branchId) ?? [])]);
    for (const userId of recipients) {
      out.push({
        userId,
        type: 'LEGAL_THRESHOLD',
        title: `Hukuki takip eşiği aşıldı: ${r.fileNo}`,
        body: `En eski açık taksit ${r.maxDays} gündür gecikmede (eşik ${thresholdDays - 1}+ gün).`,
        link: STAFF_NOTIFICATION_LINKS.LEGAL_THRESHOLD,
        payload: { fileId: r.fileId, fileNo: r.fileNo, branchId: r.branchId, daysOverdue: r.maxDays, thresholdDays },
        dedupeKey: `legal-threshold-${r.planId}-${userId}`,
      });
    }
  }
  return insertAndPush(out);
};

// ══════════ Muhasebe digests — §34 "Tahsilat kontrolü" (client 2026-11-02) ══════════
// §39 names no recipient roles; the client decided Muhasebe hears about the
// collections it controls, as ONE digest per user per day (never one row
// per file): Bugün vadesi gelen and Vadesi geçti at 08:30, Hukuki takip
// eşiği aşıldı with the 00:15 pass. Görev gecikti needs nothing here — it
// reaches whoever owns the task, Muhasebe included (runTaskOverdueDigest).
//
// Who: every ACTIVE user of these roles, each narrowed to their own §13.1
// scope with the same fileScopeFilter every read uses. Adding the
// GENERAL_MANAGER later is one line here.
export const DIGEST_RECIPIENT_ROLES: readonly Role[] = [Role.ACCOUNTING];

type DigestRecipient = { id: string; role: Role; branchId: string | null };

const digestRecipients = async (): Promise<DigestRecipient[]> =>
  prisma.user.findMany({
    where: { isActive: true, role: { in: [...DIGEST_RECIPIENT_ROLES] } },
    select: { id: true, role: true, branchId: true },
    orderBy: { id: 'asc' },
  });

// The candidate files this recipient's scope lets them see; null = all of
// them (an unrestricted scope needs no query).
const visibleFileIds = async (user: DigestRecipient, fileIds: readonly string[]): Promise<Set<string> | null> => {
  const scope = fileScopeFilter({ userId: user.id, role: user.role, branchId: user.branchId, sessionId: '' });
  if (Object.keys(scope).length === 0) return null;
  const rows = await prisma.receivableFile.findMany({ where: { AND: [scope, { id: { in: [...new Set(fileIds)] } }] }, select: { id: true } });
  return new Set(rows.map((r) => r.id));
};

const branchNamesOf = async (branchIds: readonly string[]): Promise<Map<string, string>> => {
  const rows = await prisma.branch.findMany({ where: { id: { in: [...new Set(branchIds)] } }, select: { id: true, name: true } });
  return new Map(rows.map((b) => [b.id, b.name]));
};

const summaryRowSchema = z.object({
  fileId: z.string().uuid(),
  branchId: z.string().uuid(),
  currency: z.string(),
  remaining: z.instanceof(Prisma.Decimal),
});

// Still-open installments whose effective due date (§8.1:
// COALESCE(carriedDueDate, dueDate)) is `day`, on the ACTIVE plan of an
// ACTIVE file — the same rule as readDueToday / runOverdueDigest.
const readOpenDueOn = async (day: string): Promise<SummaryInstallment[]> => {
  const rows = await prisma.$queryRaw`
    SELECT f.id AS "fileId", f."branchId" AS "branchId", f.currency AS currency, (i.amount - i."paidAmount") AS remaining
    FROM "Installment" i
    JOIN "InstallmentPlan" p ON p.id = i."planId" AND p.status = 'ACTIVE'
    JOIN "ReceivableFile" f ON f.id = p."fileId" AND f.status = 'ACTIVE'
    WHERE i.status <> 'CANCELLED'
      AND i.amount > i."paidAmount"
      AND COALESCE(i."carriedDueDate", i."dueDate") = ${day}::date
  `;
  return z
    .array(summaryRowSchema)
    .parse(rows)
    .map((r) => ({ fileId: r.fileId, branchId: r.branchId, currency: r.currency, remaining: decimalToMinorUnits(r.remaining) }));
};

export type AccountingDailyDigestsResult = { recipients: number; dueToday: number; overdue: number };

// 08:30: Bugün vadesi gelen (today) and Vadesi geçti (yesterday). One row
// per (type, day, user) by dedupeKey; a re-run or retry inserts and pushes
// nothing new.
export const runAccountingDailyDigests = async (today: LocalDate): Promise<AccountingDailyDigestsResult> => {
  const todayIso = isoDay(today);
  const yesterdayIso = new Date(Date.UTC(today.year, today.month - 1, today.day - 1)).toISOString().slice(0, 10);
  const recipients = await digestRecipients();
  if (recipients.length === 0) return { recipients: 0, dueToday: 0, overdue: 0 };

  const [dueRows, overdueRows] = await Promise.all([readOpenDueOn(todayIso), readOpenDueOn(yesterdayIso)]);
  if (dueRows.length === 0 && overdueRows.length === 0) return { recipients: recipients.length, dueToday: 0, overdue: 0 };
  const names = await branchNamesOf([...dueRows, ...overdueRows].map((r) => r.branchId));
  const allFileIds = [...dueRows, ...overdueRows].map((r) => r.fileId);

  const due: NewNotification[] = [];
  const overdue: NewNotification[] = [];
  for (const user of recipients) {
    const visible = await visibleFileIds(user, allFileIds);
    const mine = (rows: SummaryInstallment[]): SummaryInstallment[] => (visible === null ? rows : rows.filter((r) => visible.has(r.fileId)));
    const d = dueTodaySummaryDigest(todayIso, mine(dueRows), names);
    if (d) {
      due.push({
        userId: user.id,
        type: 'DUE_TODAY_SUMMARY',
        title: d.title,
        body: d.body,
        link: STAFF_NOTIFICATION_LINKS.DUE_TODAY_SUMMARY,
        payload: d.payload,
        dedupeKey: `due-today-summary-${todayIso}-${user.id}`,
      });
    }
    const o = overdueSummaryDigest(yesterdayIso, mine(overdueRows), names);
    if (o) {
      overdue.push({
        userId: user.id,
        type: 'OVERDUE_SUMMARY',
        title: o.title,
        body: o.body,
        link: STAFF_NOTIFICATION_LINKS.OVERDUE_SUMMARY,
        payload: o.payload,
        // Keyed by the day it was sent (today), like every daily digest.
        dedupeKey: `overdue-summary-${todayIso}-${user.id}`,
      });
    }
  }
  return { recipients: recipients.length, dueToday: await insertAndPush(due), overdue: await insertAndPush(overdue) };
};

const legalSummaryRowSchema = z.object({
  fileId: z.string().uuid(),
  planId: z.string().uuid(),
  fileNo: z.string(),
  branchId: z.string().uuid(),
  currency: z.string(),
  maxDays: z.number().int(),
  openBalance: z.instanceof(Prisma.Decimal),
});

// The plan versions already reported to this user in an earlier digest —
// so each file (per plan version, as for notifyLegalThreshold) is in one
// digest only: "crossing" means first seen past the threshold.
const reportedLegalPlans = async (userId: string): Promise<Set<string>> => {
  const rows = await prisma.$queryRaw<Array<{ planId: string }>>`
    SELECT DISTINCT f->>'planId' AS "planId"
    FROM "StaffNotification" n
    CROSS JOIN LATERAL jsonb_array_elements(n.payload->'files') f
    WHERE n."userId" = ${userId}::uuid AND n.type = 'LEGAL_THRESHOLD_SUMMARY'
  `;
  return new Set(rows.map((r) => r.planId));
};

// 00:15, after the task pass: ONE digest per user per night of the files
// that crossed the hukuki takip eşiği (the last §20 class), with each one's
// open balance. Same candidate rule as notifyLegalThreshold.
export const runLegalThresholdDigest = async (today: LocalDate, thresholdDays: number): Promise<number> => {
  const day = isoDay(today);
  const recipients = await digestRecipients();
  if (recipients.length === 0) return 0;
  const rows = z.array(legalSummaryRowSchema).parse(
    await prisma.$queryRaw`
      WITH late AS (
        SELECT f.id AS "fileId", p.id AS "planId", f."fileNo", f."branchId", f.currency,
          MAX(${day}::date - COALESCE(i."carriedDueDate", i."dueDate"))::int AS "maxDays"
        FROM "Installment" i
        JOIN "InstallmentPlan" p ON p.id = i."planId" AND p.status = 'ACTIVE'
        JOIN "ReceivableFile" f ON f.id = p."fileId" AND f.status = 'ACTIVE'
        WHERE i.status IN ('OVERDUE', 'PARTIAL_OVERDUE')
        GROUP BY f.id, p.id
        HAVING MAX(${day}::date - COALESCE(i."carriedDueDate", i."dueDate")) >= ${thresholdDays}
      )
      SELECT l.*, (
        SELECT COALESCE(SUM(i.amount - i."paidAmount"), 0)
        FROM "Installment" i
        WHERE i."planId" = l."planId" AND i.status <> 'CANCELLED'
      ) AS "openBalance"
      FROM late l
    `,
  );
  if (rows.length === 0) return 0;
  const names = await branchNamesOf(rows.map((r) => r.branchId));

  const out: NewNotification[] = [];
  for (const user of recipients) {
    const [visible, reported] = await Promise.all([visibleFileIds(user, rows.map((r) => r.fileId)), reportedLegalPlans(user.id)]);
    const files: LegalThresholdSummaryFile[] = rows
      .filter((r) => (visible === null || visible.has(r.fileId)) && !reported.has(r.planId))
      .map((r) => ({
        fileId: r.fileId,
        planId: r.planId,
        fileNo: r.fileNo,
        branchId: r.branchId,
        branchName: names.get(r.branchId) ?? '',
        daysOverdue: r.maxDays,
        openBalance: decimalToMinorUnits(r.openBalance).toString(),
        currency: r.currency,
      }));
    const d = legalThresholdSummaryDigest(day, thresholdDays, files);
    if (!d) continue;
    out.push({
      userId: user.id,
      type: 'LEGAL_THRESHOLD_SUMMARY',
      title: d.title,
      body: d.body,
      link: STAFF_NOTIFICATION_LINKS.LEGAL_THRESHOLD_SUMMARY,
      payload: d.payload,
      dedupeKey: `legal-threshold-summary-${day}-${user.id}`,
    });
  }
  return insertAndPush(out);
};
