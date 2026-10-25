import type { SecurityAuditLogQueryInput } from '@alacak-takip/shared';
import type { Prisma } from '@prisma/client';

import { prisma } from '../db.js';
import type { TraceContext } from '../middlewares/traceContext.js';

export type AuditEntryInput = {
  userId: string | null;
  action: string;
  entityType: string;
  entityId: string;
  oldValue?: unknown;
  newValue?: unknown;
  ip?: string | null;
  userAgent?: string | null;
  note?: string;
};




export const writeAuditLog = async (
  tx: Prisma.TransactionClient,
  trace: TraceContext | undefined,
  input: AuditEntryInput,
): Promise<void> => {
  await tx.auditLog.create({
    data: {
      userId: input.userId,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId,
      ip: input.ip ?? null,
      userAgent: input.userAgent ?? null,
      requestId: trace?.requestId ?? null,
      ...(input.note !== undefined ? { note: input.note } : {}),
      ...(input.oldValue !== undefined ? { oldValue: input.oldValue as Prisma.InputJsonValue } : {}),
      ...(input.newValue !== undefined ? { newValue: input.newValue as Prisma.InputJsonValue } : {}),
    },
  });
};








export type SecurityEventType =
  | 'LOGIN_FAILED'
  | 'STEP_UP_FAILED'
  | 'PERMISSION_DENIED'
  | 'SESSION_REVOKED'
  | 'MFA_ENROLLMENT_FAILED'
  | 'RECOVERY_CODE_USED'
  | 'DUPLICATE_CUSTOMER_BLOCKED';

const SECURITY_EVENT_ACTIONS: Record<SecurityEventType, string> = {
  LOGIN_FAILED: 'auth.login_failed',
  STEP_UP_FAILED: 'auth.step_up_failed',
  PERMISSION_DENIED: 'authz.permission_denied',
  SESSION_REVOKED: 'auth.session_revoked',
  MFA_ENROLLMENT_FAILED: 'auth.mfa_enrollment_failed',
  
  
  RECOVERY_CODE_USED: 'auth.recovery_code_used',
  
  
  
  
  DUPLICATE_CUSTOMER_BLOCKED: 'customer.duplicate_blocked',
};

const ACTION_TO_SECURITY_EVENT_TYPE: Record<string, SecurityEventType> = Object.fromEntries(
  Object.entries(SECURITY_EVENT_ACTIONS).map(([eventType, action]) => [action, eventType as SecurityEventType]),
);

export type SecurityEventInput = {
  eventType: SecurityEventType;
  userId: string | null;
  entityType: string;
  entityId: string;
  ip?: string | null;
  userAgent?: string | null;
  requestId?: string | null;
  note?: string;
};

export const writeSecurityEvent = async (input: SecurityEventInput): Promise<void> => {
  await prisma.auditLog.create({
    data: {
      userId: input.userId,
      action: SECURITY_EVENT_ACTIONS[input.eventType],
      entityType: input.entityType,
      entityId: input.entityId,
      ip: input.ip ?? null,
      userAgent: input.userAgent ?? null,
      requestId: input.requestId ?? null,
      ...(input.note !== undefined ? { note: input.note } : {}),
    },
  });
};

export type SecurityAuditLogEntry = {
  id: string;
  occurredAt: Date;
  eventType: SecurityEventType | null;
  userId: string | null;
  entityType: string;
  entityId: string;
  ip: string | null;
  userAgent: string | null;
  note: string | null;
};

export type SecurityAuditLogResult = {
  items: SecurityAuditLogEntry[];
  total: number;
  page: number;
  pageSize: number;
};






export const getSecurityAuditLog = async (query: SecurityAuditLogQueryInput): Promise<SecurityAuditLogResult> => {
  const actions = query.eventType ? [SECURITY_EVENT_ACTIONS[query.eventType]] : Object.values(SECURITY_EVENT_ACTIONS);

  const where: Prisma.AuditLogWhereInput = {
    action: { in: actions },
    ...(query.userId !== undefined ? { userId: query.userId } : {}),
    ...(query.ip !== undefined ? { ip: query.ip } : {}),
    ...(query.dateFrom !== undefined || query.dateTo !== undefined
      ? {
          occurredAt: {
            ...(query.dateFrom !== undefined ? { gte: query.dateFrom } : {}),
            ...(query.dateTo !== undefined ? { lte: query.dateTo } : {}),
          },
        }
      : {}),
  };

  const [rows, total] = await Promise.all([
    prisma.auditLog.findMany({
      where,
      orderBy: { occurredAt: 'desc' },
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    }),
    prisma.auditLog.count({ where }),
  ]);

  return {
    items: rows.map((r) => ({
      id: r.id.toString(),
      occurredAt: r.occurredAt,
      eventType: ACTION_TO_SECURITY_EVENT_TYPE[r.action] ?? null,
      userId: r.userId,
      entityType: r.entityType,
      entityId: r.entityId,
      ip: r.ip,
      userAgent: r.userAgent,
      note: r.note,
    })),
    total,
    page: query.page,
    pageSize: query.pageSize,
  };
};
