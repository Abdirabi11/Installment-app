import type { SecurityEventTypeInput } from '@alacak-takip/shared';

// Mirrors packages/api/src/services/audit.service.ts's SecurityAuditLogEntry
// — §14.1's four categories, distinct from the financial AuditLog's own
// action vocabulary (plan.activate, collection.post, ...).
export type SecurityAuditLogEntry = {
  id: string;
  occurredAt: string;
  eventType: SecurityEventTypeInput | null;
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

export type SecurityAuditLogParams = {
  eventType?: SecurityEventTypeInput;
  userId?: string;
  ip?: string;
  dateFrom?: string;
  dateTo?: string;
  page?: number;
  pageSize?: number;
};
