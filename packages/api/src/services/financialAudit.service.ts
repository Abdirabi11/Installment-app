import { presentFinancialAuditRow } from '@alacak-takip/domain';
import type { FinancialAuditActor, FinancialAuditEntry, FinancialAuditPage, FinancialAuditQueryInput } from '@alacak-takip/shared';
import { Role } from '@prisma/client';

import { findFinancialAuditActors, findFinancialAuditRows } from '../repositories/sql/audit.repository.js';
import type { AuthContext } from '../security/authContext.js';
import { istanbulDayStart } from './localDate.util.js';

// GET /admin/financial-audit — the financial trail for SYSTEM_ADMIN and
// GENERAL_MANAGER (VIEW_FINANCIAL_AUDIT). Read-only over audit_logs.
// Customer names are withheld from SYSTEM_ADMIN: §13.2 keeps that role out
// of customer data, so it sees the customer number only.
export const getFinancialAuditTrail = async (actor: AuthContext, query: FinancialAuditQueryInput): Promise<FinancialAuditPage> => {
  const { rows, total } = await findFinancialAuditRows(
    {
      action: query.action,
      userId: query.userId,
      from: query.dateFrom ? istanbulDayStart(query.dateFrom) : undefined,
      to: query.dateTo ? istanbulDayStart(query.dateTo, 1) : undefined,
    },
    { offset: (query.page - 1) * query.pageSize, limit: query.pageSize },
  );
  const showCustomerNames = actor.role !== Role.SYSTEM_ADMIN;

  const items = rows.map((r): FinancialAuditEntry => {
    const shown = presentFinancialAuditRow({ action: r.action, newValue: r.newValue, note: r.note, entityAmount: r.entityAmount });
    return {
      id: r.id.toString(),
      occurredAt: r.occurredAt.toISOString(),
      action: r.action,
      user: r.userId ? { id: r.userId, name: r.userName ?? 'Silinmiş kullanıcı' } : null,
      file: r.fileId && r.fileNo ? { id: r.fileId, fileNo: r.fileNo } : null,
      customer:
        r.customerId && r.customerNo
          ? { id: r.customerId, customerNo: r.customerNo, name: showCustomerNames ? r.customerName : null }
          : null,
      amount: shown.amount === null ? null : shown.amount.toString(),
      currency: 'TRY',
      reason: shown.reason,
      details: shown.details,
    };
  });
  return { items, total, page: query.page, pageSize: query.pageSize };
};

export const listFinancialAuditActors = (): Promise<FinancialAuditActor[]> => findFinancialAuditActors();
