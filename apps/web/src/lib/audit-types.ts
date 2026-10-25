import type { SecurityEventTypeInput } from '@alacak-takip/shared';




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
