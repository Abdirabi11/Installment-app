'use client';

import type { SecurityEventTypeInput } from '@alacak-takip/shared';
import { securityEventTypeSchema } from '@alacak-takip/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';

import { Pagination } from '../../_components/pagination';
import { AuditTabs } from '../_components/audit-tabs';
import { adminUserKeys, listUsers } from '@/lib/admin-api';
import { getAuditLogs } from '@/lib/audit-api';
import { getApiErrorMessage } from '@/lib/errors';
import { useAuthStore } from '@/store/auth.store';

// The 2FA event types are no longer written (2FA was removed); their
// labels stay so rows recorded before that still read correctly.
const EVENT_TYPE_LABELS: Record<SecurityEventTypeInput, string> = {
  LOGIN_FAILED: 'Başarısız Giriş',
  STEP_UP_FAILED: 'Başarısız Kimlik Doğrulama (2FA)',
  PERMISSION_DENIED: 'Yetki Reddi',
  SESSION_REVOKED: 'Oturum İptali',
  MFA_ENROLLMENT_FAILED: 'Başarısız 2FA Kaydı',
  RECOVERY_CODE_USED: 'Kurtarma Kodu Kullanıldı',
  DUPLICATE_CUSTOMER_BLOCKED: 'Mükerrer Müşteri Engellendi',
  PASSWORD_CONFIRMATION_FAILED: 'Hatalı Şifre Onayı',
};

const EVENT_TYPE_STYLES: Record<SecurityEventTypeInput, string> = {
  LOGIN_FAILED: 'bg-amber-100 text-amber-800',
  STEP_UP_FAILED: 'bg-orange-100 text-orange-800',
  PERMISSION_DENIED: 'bg-red-100 text-red-800',
  SESSION_REVOKED: 'bg-slate-100 text-slate-700',
  MFA_ENROLLMENT_FAILED: 'bg-orange-100 text-orange-800',
  RECOVERY_CODE_USED: 'bg-purple-100 text-purple-800',
  DUPLICATE_CUSTOMER_BLOCKED: 'bg-sky-100 text-sky-800',
  PASSWORD_CONFIRMATION_FAILED: 'bg-amber-100 text-amber-800',
};

export default function AuditLogsPage() {
  const role = useAuthStore((s) => s.user?.role);

  const [eventType, setEventType] = useState<SecurityEventTypeInput | ''>('');
  const [userId, setUserId] = useState('');
  const [ip, setIp] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [page, setPage] = useState(1);
  // Names behind the user filter and the table (a staff of this size fits
  // one page of the admin user list).
  const usersQuery = useQuery({ queryKey: adminUserKeys.list({ page: 1, pageSize: 100 }), queryFn: () => listUsers({ page: 1, pageSize: 100 }) });
  const userName = (id: string): string | undefined => usersQuery.data?.items.find((u) => u.id === id)?.fullName;
  const pageSize = 25;

  const params = {
    ...(eventType ? { eventType } : {}),
    ...(userId ? { userId } : {}),
    ...(ip ? { ip } : {}),
    ...(dateFrom ? { dateFrom } : {}),
    ...(dateTo ? { dateTo } : {}),
    page,
    pageSize,
  };

  // CRITICAL: gated client-side before the query even runs — a non-admin
  // never issues the request at all, not just gets a hidden link. The
  // server's rbacMiddleware('MANAGE_USERS') is the real boundary regardless
  // (§14.1), this is the "display a 403 Forbidden state" half of it.
  const query = useQuery({
    queryKey: ['audit-logs', params],
    queryFn: () => getAuditLogs(params),
    enabled: role === 'SYSTEM_ADMIN',
  });

  if (role !== 'SYSTEM_ADMIN') {
    return (
      <div className="rounded-lg border border-red-200 bg-red-50 p-6 text-center">
        <p className="text-lg font-semibold text-red-800">403 — Erişim Reddedildi</p>
        <p className="mt-1 text-sm text-red-700">Bu sayfayı yalnızca Sistem Yöneticileri görüntüleyebilir.</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <AuditTabs />

      <div className="flex flex-wrap items-end gap-4 rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-slate-600">Olay Türü</span>
          <select
            value={eventType}
            onChange={(e) => {
              setEventType(e.target.value as SecurityEventTypeInput | '');
              setPage(1);
            }}
            className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
          >
            <option value="">Tümü</option>
            {securityEventTypeSchema.options.map((t) => (
              <option key={t} value={t}>
                {EVENT_TYPE_LABELS[t]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-slate-600">Kullanıcı</span>
          <select
            value={userId}
            onChange={(e) => {
              setUserId(e.target.value);
              setPage(1);
            }}
            disabled={!usersQuery.isSuccess}
            className="w-56 rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm"
          >
            <option value="">{usersQuery.isPending ? 'Yükleniyor…' : 'Tüm kullanıcılar'}</option>
            {(usersQuery.data?.items ?? []).map((u) => (
              <option key={u.id} value={u.id}>
                {u.fullName} ({u.email}){u.isActive ? '' : ' — pasif'}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-slate-600">IP Adresi</span>
          <input
            type="text"
            value={ip}
            onChange={(e) => {
              setIp(e.target.value);
              setPage(1);
            }}
            className="w-40 rounded-md border border-slate-300 px-2 py-1.5 text-sm"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-slate-600">Başlangıç</span>
          <input
            type="date"
            value={dateFrom}
            onChange={(e) => {
              setDateFrom(e.target.value);
              setPage(1);
            }}
            className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-slate-600">Bitiş</span>
          <input
            type="date"
            value={dateTo}
            onChange={(e) => {
              setDateTo(e.target.value);
              setPage(1);
            }}
            className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
          />
        </label>
      </div>

      {query.isPending && <p className="text-sm text-slate-500">Yükleniyor…</p>}
      {query.isError && (
        <p role="alert" className="text-sm text-red-600">
          {getApiErrorMessage(query.error, 'Denetim kayıtları yüklenemedi.')}
        </p>
      )}

      {query.isSuccess && (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white shadow-sm">
          <table className="min-w-full divide-y divide-slate-200 text-xs">
            <thead className="bg-slate-50 text-left font-medium uppercase tracking-wide text-slate-500">
              <tr>
                <th className="whitespace-nowrap px-3 py-2">Zaman</th>
                <th className="whitespace-nowrap px-3 py-2">Olay</th>
                <th className="whitespace-nowrap px-3 py-2">Kullanıcı</th>
                <th className="whitespace-nowrap px-3 py-2">Varlık Türü</th>
                <th className="whitespace-nowrap px-3 py-2">Varlık ID</th>
                <th className="whitespace-nowrap px-3 py-2">IP</th>
                <th className="whitespace-nowrap px-3 py-2">Tarayıcı</th>
                <th className="whitespace-nowrap px-3 py-2">Not</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {query.data.items.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-3 py-6 text-center text-slate-500">
                    Kayıt bulunamadı.
                  </td>
                </tr>
              ) : (
                query.data.items.map((entry) => (
                  <tr key={entry.id} className="align-top">
                    <td className="whitespace-nowrap px-3 py-2 text-slate-500">{new Date(entry.occurredAt).toLocaleString('tr-TR')}</td>
                    <td className="whitespace-nowrap px-3 py-2">
                      {entry.eventType ? (
                        <span className={`rounded-full px-2 py-0.5 font-medium ${EVENT_TYPE_STYLES[entry.eventType]}`}>
                          {EVENT_TYPE_LABELS[entry.eventType]}
                        </span>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-slate-600">{entry.userId ? (userName(entry.userId) ?? entry.userId) : '—'}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-slate-600">{entry.entityType}</td>
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-slate-600">{entry.entityId}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-slate-600">{entry.ip ?? '—'}</td>
                    <td className="max-w-xs truncate px-3 py-2 text-slate-500" title={entry.userAgent ?? undefined}>
                      {entry.userAgent ?? '—'}
                    </td>
                    <td className="max-w-xs px-3 py-2 text-slate-500">{entry.note ?? '—'}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
          <Pagination page={query.data.page} pageSize={query.data.pageSize} total={query.data.total} onPageChange={setPage} />
        </div>
      )}
    </div>
  );
}
