'use client';

import { PLAN_CHANGE_KIND_LABELS, type PlanChangeKind, type ReceivableTypeInput } from '@alacak-takip/shared';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';

import { DateRangeError, ListFilterFields } from '../_components/filters/list-filter-fields';
import { Pagination } from '../_components/pagination';
import { ReceivableTypeBadge } from '../_components/receivable-type-badge';
import { TypeSelect } from '../_components/type-select';
import { getApiErrorMessage } from '@/lib/errors';
import { useListFilters } from '@/lib/list-filters';
import { listPlans } from '@/lib/menu-lists-api';
import { formatMinorUnits } from '@/lib/money-format';

const STATUS_LABELS: Record<string, string> = {
  ACTIVE: 'Yürürlükte',
  SUPERSEDED: 'Eski Sürüm',
  COMPLETED: 'Tamamlandı',
  CANCELLED: 'İptal',
  DRAFT: 'Taslak',
};
const dayTr = (d: string | null): string => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}` : '—');

// §3 "Taksit Planları": every plan in scope — file, customer, version,
// status, next due date, open amount — with filters (status, Alacak Türü,
// branch, activation date, overdue only, search by file no / customer).
export default function PlansPage() {
  const [status, setStatus] = useState('ACTIVE');
  const [type, setType] = useState<ReceivableTypeInput | ''>('');
  const [q, setQ] = useState('');
  const [overdueOnly, setOverdueOnly] = useState(false);
  const [page, setPage] = useState(1);
  const { filters, setFilters, rangeInvalid } = useListFilters(() => setPage(1));
  const params = { status, type, q: q.trim() || undefined, overdueOnly: overdueOnly ? 'true' : undefined, ...filters, page, pageSize: 20 };
  const query = useQuery({ queryKey: ['plans', params], queryFn: () => listPlans(params), enabled: !rangeInvalid });

  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-xl font-semibold text-slate-900">Taksit Planları</h1>
      <div className="flex flex-wrap items-end gap-4 rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-slate-600">Ara (dosya no / müşteri)</span>
          <input value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} className="rounded-md border border-slate-300 px-2 py-1.5 text-sm" />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-slate-600">Durum</span>
          <select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} className="rounded-md border border-slate-300 px-2 py-1.5 text-sm">
            {Object.entries(STATUS_LABELS).map(([k, v]) => (
              <option key={k} value={k}>{v}</option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-slate-600">Alacak Türü</span>
          <TypeSelect value={type} onChange={(v) => { setType(v); setPage(1); }} />
        </label>
        <ListFilterFields idPrefix="plans" filters={filters} onChange={setFilters} dateLabel="Aktifleştirme" />
        <label className="flex items-center gap-2 pb-2 text-sm text-slate-700">
          <input type="checkbox" checked={overdueOnly} onChange={(e) => { setOverdueOnly(e.target.checked); setPage(1); }} />
          Yalnızca gecikmesi olanlar
        </label>
      </div>
      {rangeInvalid && <DateRangeError />}
      {query.isPending && !rangeInvalid && <p className="text-sm text-slate-500">Yükleniyor…</p>}
      {query.isError && <p role="alert" className="text-sm text-red-600">{getApiErrorMessage(query.error, 'Planlar yüklenemedi.')}</p>}
      {query.isSuccess && (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white shadow-sm">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-3">Dosya</th>
                <th className="px-4 py-3">Müşteri</th>
                <th className="px-4 py-3">Sürüm</th>
                <th className="px-4 py-3">Durum</th>
                <th className="px-4 py-3">Sonraki Vade</th>
                <th className="px-4 py-3 text-right">Açık Tutar</th>
                <th className="px-4 py-3 text-right">Gecikmiş</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {query.data.items.length === 0 && (
                <tr><td colSpan={7} className="px-4 py-6 text-center text-slate-500">Kayıt bulunamadı.</td></tr>
              )}
              {query.data.items.map((p) => (
                <tr key={p.planId}>
                  <td className="px-4 py-2">
                    <Link href={`/files/${p.fileId}`} className="font-medium text-slate-900 underline-offset-2 hover:underline">{p.fileNo}</Link>
                    <ReceivableTypeBadge type={p.type} className="ml-2" />
                  </td>
                  <td className="px-4 py-2"><Link href={`/customers/${p.customerId}`} className="underline-offset-2 hover:underline">{p.customerName}</Link></td>
                  <td className="px-4 py-2 text-slate-600">v{p.version} · {PLAN_CHANGE_KIND_LABELS[p.changeKind as PlanChangeKind] ?? p.changeKind} · {p.installmentCount} taksit</td>
                  <td className="px-4 py-2 text-slate-600">{STATUS_LABELS[p.status] ?? p.status}</td>
                  <td className="px-4 py-2 text-slate-600">{dayTr(p.nextDueDate)}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{formatMinorUnits(p.openAmount, p.currency)}</td>
                  <td className={`px-4 py-2 text-right tabular-nums ${BigInt(p.overdueAmount) > 0n ? 'text-red-700' : 'text-slate-400'}`}>{formatMinorUnits(p.overdueAmount, p.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <Pagination page={page} pageSize={20} total={query.data.total} onPageChange={setPage} />
        </div>
      )}
    </div>
  );
}
