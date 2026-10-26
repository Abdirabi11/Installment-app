'use client';

import type { FileStatusInput } from '@alacak-takip/shared';
import { fileStatusSchema } from '@alacak-takip/shared';
import { useQuery } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useState, type FormEvent } from 'react';

import { DrilldownChips } from '../_components/filters/drilldown-chips';
import { DateRangeError, ListFilterFields } from '../_components/filters/list-filter-fields';
import { Pagination } from '../_components/pagination';
import { ReceivableTypeBadge } from '../_components/receivable-type-badge';
import { searchFiles } from '@/lib/file-api';
import { getApiErrorMessage } from '@/lib/errors';
import { useDrilldown } from '@/lib/drilldown';
import { useListFilters } from '@/lib/list-filters';
import { formatMinorUnits } from '@/lib/money-format';

const STATUS_LABELS: Record<FileStatusInput, string> = {
  DRAFT: 'Taslak',
  ACTIVE: 'Aktif',
  COMPLETED: 'Tamamlandı',
  WRITTEN_OFF: 'Silindi',
  CANCELLED: 'İptal',
};

export default function FilesPage() {
  const [q, setQ] = useState('');
  const [submittedQ, setSubmittedQ] = useState('');
  const searchParams = useSearchParams();
  // A dashboard link may open the list on a status (e.g. ?status=ACTIVE).
  const [status, setStatus] = useState<FileStatusInput | ''>(() => {
    const parsed = fileStatusSchema.safeParse(searchParams.get('status'));
    return parsed.success ? parsed.data : '';
  });
  const [page, setPage] = useState(1);
  const pageSize = 20;
  const { filters, setFilters, rangeInvalid } = useListFilters(() => setPage(1));
  const { drilldown, clear } = useDrilldown();

  const query = useQuery({
    queryKey: ['files', { q: submittedQ, status, ...filters, ...drilldown, page, pageSize }],
    queryFn: () => searchFiles({ ...filters, ...drilldown, ...(submittedQ ? { q: submittedQ } : {}), ...(status ? { status } : {}), page, pageSize }),
    enabled: !rangeInvalid,
  });

  const isForbidden = isAxiosError(query.error) && query.error.response?.status === 403;

  const handleSearch = (e: FormEvent): void => {
    e.preventDefault();
    setPage(1);
    setSubmittedQ(q.trim());
  };

  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-xl font-semibold text-slate-900">Alacak Dosyaları</h1>

      <form onSubmit={handleSearch} className="flex flex-wrap items-end gap-4 rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-slate-600">Dosya No / Hasta Adı</span>
          <input
            type="text"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Ara…"
            className="w-56 rounded-md border border-slate-300 px-2 py-1.5 text-sm"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-slate-600">Durum</span>
          <select
            value={status}
            onChange={(e) => {
              setStatus(e.target.value as FileStatusInput | '');
              setPage(1);
            }}
            className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
          >
            <option value="">Tümü</option>
            {fileStatusSchema.options.map((s) => (
              <option key={s} value={s}>
                {STATUS_LABELS[s]}
              </option>
            ))}
          </select>
        </label>
        <ListFilterFields idPrefix="files" filters={filters} onChange={setFilters} dateLabel="Açılış tarihi" />
        <button type="submit" className="rounded-md bg-slate-900 px-4 py-1.5 text-sm font-medium text-white hover:bg-slate-800">
          Ara
        </button>
      </form>
      {rangeInvalid && <DateRangeError />}
      <DrilldownChips drilldown={drilldown} onClear={(key) => { clear(key); setPage(1); }} />

      {!rangeInvalid && query.isPending && <p className="text-sm text-slate-500">Yükleniyor…</p>}
      {query.isError && isForbidden && <p className="text-sm text-slate-500">Bu rol için dosya verisine erişim bulunmuyor.</p>}
      {query.isError && !isForbidden && (
        <p role="alert" className="text-sm text-red-600">
          {getApiErrorMessage(query.error, 'Alacak dosyaları yüklenemedi.')}
        </p>
      )}

      {query.isSuccess && (
        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-3">Dosya No</th>
                <th className="px-4 py-3">Hasta Adı</th>
                <th className="px-4 py-3">Tür</th>
                <th className="px-4 py-3">Toplam Tutar</th>
                <th className="px-4 py-3">Durum</th>
                <th className="px-4 py-3">Açılış</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {query.data.items.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-6 text-center text-slate-500">
                    Kayıt bulunamadı.
                  </td>
                </tr>
              ) : (
                query.data.items.map((file) => (
                  <tr key={file.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3 font-medium text-slate-900">
                      <Link href={`/files/${file.id}`} className="underline-offset-2 hover:underline">
                        {file.fileNo}
                      </Link>
                    </td>
                    <td className="px-4 py-3 font-medium text-slate-800">
                      <Link href={`/customers/${file.customerId}`} className="underline-offset-2 hover:underline">
                        {file.customerName}
                      </Link>
                    </td>
                    <td className="px-4 py-3">
                      <ReceivableTypeBadge type={file.type} />
                    </td>
                    <td className="px-4 py-3 text-slate-700">{formatMinorUnits(file.totalAmount, file.currency)}</td>
                    <td className="px-4 py-3 text-slate-500">{STATUS_LABELS[file.status]}</td>
                    <td className="px-4 py-3 text-slate-500">{new Date(file.openedAt).toLocaleDateString('tr-TR')}</td>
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
