import { buildDailyDueDigests, type DigestStaffMember, type DueTodayInstallment, type LocalDate } from '@alacak-takip/domain';
import {
  dailyDueReminderPayloadSchema,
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
  payload: dailyDueReminderPayloadSchema.parse(n.payload),
  readAt: n.readAt?.toISOString() ?? null,
  createdAt: n.createdAt.toISOString(),
});

// ══════════ Daily due reminder — 10:00 İstanbul (sweep queue) ══════════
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
