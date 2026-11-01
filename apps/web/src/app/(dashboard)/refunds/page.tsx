'use client';

import { PAYMENT_METHOD_LABELS } from '@alacak-takip/shared';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';

import { DateRangeError, ListFilterFields } from '../_components/filters/list-filter-fields';
import { Pagination } from '../_components/pagination';
import { getApiErrorMessage } from '@/lib/errors';
import { useListFilters } from '@/lib/list-filters';
import { listRefunds } from '@/lib/menu-lists-api';
import { formatMinorUnits } from '@/lib/money-format';

const dayTr = (d: string): string => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;

// §3 "İadeler" / §18 İade Modülü: İade Tarihi, Tutar, İade Nedeni, Ödeme
// Yöntemi, Banka / Kasa, Onaylayan, Dekont / Belge — in the user's scope.
// Refunds are issued from the file screen (İade); this is the register.
export default function RefundsPage() {
  const [page, setPage] = useState(1);
  const { filters, setFilters, rangeInvalid } = useListFilters(() => setPage(1));
  const params = { ...filters, page, pageSize: 20 };
  const query = useQuery({ queryKey: ['refunds', params], queryFn: () => listRefunds(params), enabled: !rangeInvalid });

  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-xl font-semibold text-slate-900">İadeler</h1>
      <div className="flex flex-wrap items-end gap-4 rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <ListFilterFields idPrefix="refunds" filters={filters} onChange={setFilters} dateLabel="İade tarihi" />
      </div>
      {rangeInvalid && <DateRangeError />}
      {query.isPending && !rangeInvalid && <p className="text-sm text-slate-500">Yükleniyor…</p>}
      {query.isError && <p role="alert" className="text-sm text-red-600">{getApiErrorMessage(query.error, 'İadeler yüklenemedi.')}</p>}
      {query.isSuccess && (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white shadow-sm">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-3">İade Tarihi</th>
                <th className="px-4 py-3">Dosya / Müşteri</th>
                <th className="px-4 py-3 text-right">Tutar</th>
                <th className="px-4 py-3">İade Nedeni</th>
                <th className="px-4 py-3">Ödeme Yöntemi</th>
                <th className="px-4 py-3">Banka / Kasa</th>
                <th className="px-4 py-3">Onaylayan</th>
                <th className="px-4 py-3">Dekont / Belge</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {query.data.items.length === 0 && <tr><td colSpan={8} className="px-4 py-6 text-center text-slate-500">İade kaydı yok.</td></tr>}
              {query.data.items.map((r) => (
                <tr key={r.id}>
                  <td className="px-4 py-2 text-slate-600">{dayTr(r.refundedAt)}</td>
                  <td className="px-4 py-2">
                    <Link href={`/files/${r.fileId}`} className="font-medium underline-offset-2 hover:underline">{r.fileNo}</Link>
                    <span className="block text-xs text-slate-500">{r.customerName}</span>
                  </td>
                  <td className="px-4 py-2 text-right tabular-nums">{formatMinorUnits(r.amount, r.currency)}</td>
                  <td className="max-w-xs px-4 py-2 text-slate-700">{r.reason}</td>
                  <td className="px-4 py-2 text-slate-600">{PAYMENT_METHOD_LABELS[r.method] ?? r.method}</td>
                  <td className="px-4 py-2 text-slate-600">{r.accountId ? `Hesap …${r.accountId.slice(-6).toUpperCase()}` : '—'}</td>
                  <td className="px-4 py-2 text-slate-600">{r.approvedBy.fullName ?? '—'}</td>
                  <td className="px-4 py-2 text-slate-600">{r.documentId ? <Link href={`/files/${r.fileId}`} className="underline-offset-2 hover:underline">Belge</Link> : '—'}</td>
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
