import {
  agingClassesSchema,
  DEFAULT_AGING_CLASSES,
  DUE_DATE_CHANGE_FREE_DAYS_DEFAULT,
  DUE_DATE_CHANGE_FREE_DAYS_MAX,
  SYSTEM_SETTING_KEYS,
  type AgingClass,
  type SystemSettingsDto,
  type UpdateSystemSettingsInput,
} from '@alacak-takip/shared';
import type { Prisma, PrismaClient } from '@prisma/client';
import { z } from 'zod';

import { prisma } from '../db.js';
import type { TraceContext } from '../middlewares/traceContext.js';
import type { AuthContext } from '../security/authContext.js';
import { writeAuditLog } from './audit.service.js';
import { authorizeOperation } from './authorization.service.js';

// ══════════ System settings — §34 Sistem Yöneticisi: "Sistem ayarları" ══════════
// Stored in SystemSetting (key → JSON). SYSTEM_ADMIN only (MANAGE_SETTINGS,
// at the route and here). Every change writes settings.update with the old
// and new value and the stated reason, in the same transaction (INV-8).
// Keys: DUE_DATE_CHANGE_FREE_DAYS (change requests) and AGING_BUCKETS (§20
// gecikme sınıfları).

type Db = Prisma.TransactionClient | PrismaClient;
type Meta = { ip: string | null; userAgent: string | null };

const freeDaysSchema = z.number().int().min(0).max(DUE_DATE_CHANGE_FREE_DAYS_MAX);

// DUE_DATE_CHANGE_FREE_DAYS: a vade change postponing every changed line by
// at most this many days is applied without approval. Unset or unreadable →
// the default 0 (every postponement needs approval) — the safe reading.
export const readDueDateChangeFreeDays = async (db: Db): Promise<number> => {
  const row = await db.systemSetting.findUnique({ where: { key: SYSTEM_SETTING_KEYS.DUE_DATE_CHANGE_FREE_DAYS } });
  const parsed = freeDaysSchema.safeParse(row?.value);
  return parsed.success ? parsed.data : DUE_DATE_CHANGE_FREE_DAYS_DEFAULT;
};

// §20 gecikme sınıfları: "Süreler sistem ayarlarından değiştirilebilmelidir."
// Unset, or (impossible through the API) a stored value that breaks the
// rules → §20's defaults, never a half-valid set.
export const readAgingClasses = async (db: Db = prisma): Promise<AgingClass[]> => {
  const row = await db.systemSetting.findUnique({ where: { key: SYSTEM_SETTING_KEYS.AGING_BUCKETS } });
  const parsed = agingClassesSchema.safeParse(row?.value);
  return parsed.success ? parsed.data : DEFAULT_AGING_CLASSES.map((c) => ({ ...c }));
};

export const getSystemSettings = async (): Promise<SystemSettingsDto> => {
  const rows = await prisma.systemSetting.findMany({ where: { key: { in: Object.values(SYSTEM_SETTING_KEYS) } } });
  const latest = rows.reduce<(typeof rows)[number] | null>((acc, r) => (acc === null || r.updatedAt > acc.updatedAt ? r : acc), null);
  const updatedBy = latest?.updatedBy ? await prisma.user.findUnique({ where: { id: latest.updatedBy }, select: { id: true, fullName: true } }) : null;
  return {
    dueDateChangeFreeDays: await readDueDateChangeFreeDays(prisma),
    agingClasses: await readAgingClasses(prisma),
    updatedAt: latest?.updatedAt.toISOString() ?? null,
    updatedBy: latest?.updatedBy ? { id: latest.updatedBy, fullName: updatedBy?.fullName ?? null } : null,
  };
};

const writeSetting = async (
  tx: Prisma.TransactionClient,
  auth: AuthContext,
  key: string,
  before: unknown,
  value: Prisma.InputJsonValue,
  reason: string,
  trace: TraceContext | undefined,
  meta: Meta,
): Promise<void> => {
  await tx.systemSetting.upsert({ where: { key }, create: { key, value, updatedBy: auth.userId }, update: { value, updatedBy: auth.userId } });
  await writeAuditLog(tx, trace, {
    userId: auth.userId,
    action: 'settings.update',
    entityType: 'SystemSetting',
    entityId: key,
    oldValue: { [key]: before } as Prisma.InputJsonValue,
    newValue: { [key]: value },
    ip: meta.ip,
    userAgent: meta.userAgent,
    note: reason,
  });
};

export const updateSystemSettings = async (
  auth: AuthContext,
  input: UpdateSystemSettingsInput,
  trace: TraceContext | undefined,
  meta: Meta,
  now: Date,
): Promise<SystemSettingsDto> => {
  await authorizeOperation(auth, 'MANAGE_SETTINGS', meta, now);
  await prisma.$transaction(async (tx) => {
    // Serialise concurrent edits so each audit row's oldValue is the value
    // it actually replaced.
    await tx.$queryRaw`SELECT key FROM "SystemSetting" WHERE key IN (${SYSTEM_SETTING_KEYS.DUE_DATE_CHANGE_FREE_DAYS}, ${SYSTEM_SETTING_KEYS.AGING_BUCKETS}) FOR UPDATE`;
    if (input.dueDateChangeFreeDays !== undefined) {
      const before = await readDueDateChangeFreeDays(tx);
      if (before !== input.dueDateChangeFreeDays) {
        await writeSetting(tx, auth, SYSTEM_SETTING_KEYS.DUE_DATE_CHANGE_FREE_DAYS, before, input.dueDateChangeFreeDays, input.reason, trace, meta);
      }
    }
    if (input.agingClasses !== undefined) {
      const before = await readAgingClasses(tx);
      if (JSON.stringify(before) !== JSON.stringify(input.agingClasses)) {
        await writeSetting(tx, auth, SYSTEM_SETTING_KEYS.AGING_BUCKETS, before, input.agingClasses as unknown as Prisma.InputJsonValue, input.reason, trace, meta);
      }
    }
  });
  return getSystemSettings();
};
