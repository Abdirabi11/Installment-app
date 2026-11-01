'use client';

import type { FinancialAuditAction, FinancialAuditEntry } from '@alacak-takip/shared';
import { FINANCIAL_AUDIT_ACTIONS } from '@alacak-takip/shared';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';

import { Pagination } from '../../_components/pagination';
import { AuditTabs } from '../_components/audit-tabs';
import { getApiErrorMessage } from '@/lib/errors';
import { financialAuditKeys, getFinancialAudit, getFinancialAuditActors, type FinancialAuditParams } from '@/lib/financial-audit-api';
import { formatMinorUnits } from '@/lib/money-format';
import { useAuthStore } from '@/store/auth.store';

const ACTION_LABELS: Record<FinancialAuditAction, string> = {
  'file.create': 'Dosya açıldı',
  'file.cancel': 'Dosya iptal edildi',
  'plan.activate': 'Taksit planı başlatıldı',
  'collection.post': 'Tahsilat alındı',
  'collection.cancel': 'Tahsilat iptal edildi',
  'collection.correct': 'Tahsilat düzeltildi',
  'refund.issue': 'İade yapıldı',
  'advance.apply': 'Avans mahsup edildi',
  'ledger.debt_backfill': 'Borç kaydı tamamlandı (sistem)',
  'file.due_date_change': 'Vade değiştirildi',
  'debt.reduce': 'Borç azaltıldı',
  'debt.write_off': 'Borç silindi',
};

const ACTION_STYLES: Record<FinancialAuditAction, string> = {
  'file.create': 'bg-slate-100 text-slate-700',
  'file.cancel': 'bg-red-100 text-red-800',
  'plan.activate': 'bg-sky-100 text-sky-800',
  'collection.post': 'bg-emerald-100 text-emerald-800',
  'collection.cancel': 'bg-red-100 text-red-800',
  'collection.correct': 'bg-amber-100 text-amber-800',
  'refund.issue': 'bg-amber-100 text-amber-800',
  'advance.apply': 'bg-violet-100 text-violet-800',
  'ledger.debt_backfill': 'bg-slate-100 text-slate-600',
  'file.due_date_change': 'bg-sky-100 text-sky-800',
  'debt.reduce': 'bg-amber-100 text-amber-800',
  'debt.write_off': 'bg-red-100 text-red-800',
};

// Money leaving or a debt/posting being undone: shown with a minus sign.
const OUTFLOW: ReadonlySet<FinancialAuditAction> = new Set(['collection.cancel', 'file.cancel', 'refund.issue', 'debt.reduce', 'debt.write_off']);

const MODE_LABELS: Record<string, string> = {
  AUTO: 'otomatik dağıtım',
  TARGETED: 'seçili taksite',
  MANUAL: 'elle dağıtım',
  FROM_LAST: 'sondan başlayarak',
  PROPORTIONAL: 'orantılı',
};

const describeDetails = (e: FinancialAuditEntry): string => {
  const d = e.details;
  const parts: string[] = [];
  if (d.installmentCount !== undefined) parts.push(`${d.installmentCount} taksit`);
  if (d.allocationCount !== undefined) {
    parts.push(e.action === 'collection.cancel' ? `${d.allocationCount} taksitten geri alındı` : `${d.allocationCount} taksite işlendi`);
  }
  if (d.mode !== undefined) parts.push(MODE_LABELS[d.mode] ?? d.mode);
  if (d.downPayment !== undefined) parts.push(`peşinat ${formatMinorUnits(d.downPayment, 'TRY')}`);
  if (d.replacesCollectionId !== undefined) parts.push('önceki tahsilatın yerine');
  if (parts.length === 0) return '—';
  const text = parts.join(' · ');
  return text.charAt(0).toLocaleUpperCase('tr-TR') + text.slice(1);
};

const dateTimeFormat = new Intl.DateTimeFormat('tr-TR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Istanbul' });

export default function FinancialAuditPage() {
  const role = useAuthStore((s) => s.user?.role);
  const allowed = role === 'SYSTEM_ADMIN' || role === 'GENERAL_MANAGER';
  // File pages are open to the GENERAL_MANAGER, not to SYSTEM_ADMIN (§13.2).
  const canOpenFiles = role === 'GENERAL_MANAGER';

  const [action, setAction] = useState<FinancialAuditAction | ''>('');
  const [userId, setUserId] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 25;

  const params: FinancialAuditParams = {
    ...(action ? { action } : {}),
    ...(userId ? { userId } : {}),
    ...(dateFrom ? { dateFrom } : {}),
    ...(dateTo ? { dateTo } : {}),
    page,
    pageSize,
  };
  const rangeInvalid = dateFrom !== '' && dateTo !== '' && dateFrom > dateTo;

  const actorsQuery = useQuery({ queryKey: financialAuditKeys.actors, queryFn: getFinancialAuditActors, enabled: allowed });
  const query = useQuery({
    queryKey: financialAuditKeys.list(params),
    queryFn: () => getFinancialAudit(params),
    enabled: allowed && !rangeInvalid,
  });

  if (!allowed) {
    return (
      <div className="rounded-lg border border-red-200 bg-red-50 p-6 text-center">
        <p className="text-lg font-semibold text-red-800">403 — Erişim Reddedildi</p>
        <p className="mt-1 text-sm text-red-700">Finansal denetim kayıtlarını yalnızca Genel Müdür ve Sistem Yöneticileri görüntüleyebilir.</p>
      </div>
    );
  }

  const resetting = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setPage(1);
  };
  const hasFilters = action !== '' || userId !== '' || dateFrom !== '' || dateTo !== '';

  return (
    <div className="flex flex-col gap-6">
      <AuditTabs />
      <p className="max-w-3xl text-sm text-slate-600">
        Para veya borç hareketi yaratan her işlem, işlemle aynı anda ve değiştirilemez biçimde kaydedilir: kim, ne zaman, hangi dosyada, ne kadar ve hangi gerekçeyle.
      </p>

      <div className="flex flex-wrap items-end gap-4 rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <label className="flex flex-col gap-1 text-sm" htmlFor="fa-action">
          <span className="text-slate-600">İşlem Türü</span>
          <select
            id="fa-action"
            value={action}
            onChange={(e) => resetting(setAction)(e.target.value as FinancialAuditAction | '')}
            className="rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm"
          >
            <option value="">Tümü</option>
            {FINANCIAL_AUDIT_ACTIONS.map((a) => (
              <option key={a} value={a}>
                {ACTION_LABELS[a]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm" htmlFor="fa-user">
          <span className="text-slate-600">Kullanıcı</span>
          <select
            id="fa-user"
            value={userId}
            onChange={(e) => resetting(setUserId)(e.target.value)}
            disabled={!actorsQuery.isSuccess}
            className="w-56 rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm"
          >
            <option value="">{actorsQuery.isPending ? 'Yükleniyor…' : 'Tüm kullanıcılar'}</option>
            {(actorsQuery.data ?? []).map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm" htmlFor="fa-from">
          <span className="text-slate-600">Başlangıç</span>
          <input
            id="fa-from"
            type="date"
            value={dateFrom}
            onChange={(e) => resetting(setDateFrom)(e.target.value)}
            className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm" htmlFor="fa-to">
          <span className="text-slate-600">Bitiş</span>
          <input
            id="fa-to"
            type="date"
            value={dateTo}
            onChange={(e) => resetting(setDateTo)(e.target.value)}
            className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
          />
        </label>
        {hasFilters && (
          <button
            type="button"
            onClick={() => {
              setAction('');
              setUserId('');
              setDateFrom('');
              setDateTo('');
              setPage(1);
            }}
            className="rounded-md px-3 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900"
          >
            Filtreleri temizle
          </button>
        )}
      </div>

      {rangeInvalid && (
        <p role="alert" className="text-sm text-red-600">
          Başlangıç tarihi bitiş tarihinden sonra olamaz.
        </p>
      )}
      {!rangeInvalid && query.isPending && <p className="text-sm text-slate-500">Yükleniyor…</p>}
      {query.isError && (
        <p role="alert" className="text-sm text-red-600">
          {getApiErrorMessage(query.error, 'Finansal denetim kayıtları yüklenemedi.')}
        </p>
      )}

      {!rangeInvalid && query.isSuccess && (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white shadow-sm">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
              <tr>
                <th className="whitespace-nowrap px-3 py-2">Tarih</th>
                <th className="whitespace-nowrap px-3 py-2">Kullanıcı</th>
                <th className="whitespace-nowrap px-3 py-2">İşlem</th>
                <th className="whitespace-nowrap px-3 py-2">Dosya / Müşteri</th>
                <th className="whitespace-nowrap px-3 py-2 text-right">Tutar</th>
                <th className="whitespace-nowrap px-3 py-2">Ayrıntı</th>
                <th className="whitespace-nowrap px-3 py-2">Gerekçe</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {query.data.items.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-3 py-8 text-center text-slate-500">
                    {hasFilters ? 'Bu filtrelere uyan kayıt yok.' : 'Henüz finansal işlem kaydı yok.'}
                  </td>
                </tr>
              ) : (
                query.data.items.map((e) => (
                  <tr key={e.id} className="align-top">
                    <td className="whitespace-nowrap px-3 py-2 tabular-nums text-slate-500">{dateTimeFormat.format(new Date(e.occurredAt))}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-slate-700">{e.user?.name ?? <span className="text-slate-400">Sistem</span>}</td>
                    <td className="whitespace-nowrap px-3 py-2">
                      <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${ACTION_STYLES[e.action]}`}>{ACTION_LABELS[e.action]}</span>
                    </td>
                    <td className="px-3 py-2">
                      {e.file ? (
                        canOpenFiles ? (
                          <Link href={`/files/${e.file.id}`} className="font-mono text-xs text-slate-900 underline-offset-2 hover:underline">
                            {e.file.fileNo}
                          </Link>
                        ) : (
                          <span className="font-mono text-xs text-slate-900">{e.file.fileNo}</span>
                        )
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                      {e.customer && (
                        <div className="text-xs text-slate-500">
                          {e.customer.name ? `${e.customer.name} · ` : ''}
                          {e.customer.customerNo}
                        </div>
                      )}
                    </td>
                    <td className={`whitespace-nowrap px-3 py-2 text-right tabular-nums ${OUTFLOW.has(e.action) ? 'text-red-700' : 'text-slate-900'}`}>
                      {e.amount === null ? (
                        <span className="text-slate-400">—</span>
                      ) : (
                        `${OUTFLOW.has(e.action) ? '−' : ''}${formatMinorUnits(e.amount, e.currency)}`
                      )}
                    </td>
                    <td className="px-3 py-2 text-xs text-slate-600">{describeDetails(e)}</td>
                    <td className="max-w-xs px-3 py-2 text-xs text-slate-600">{e.reason ?? <span className="text-slate-400">—</span>}</td>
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
