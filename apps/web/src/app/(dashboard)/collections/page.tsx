'use client';

import type { PaymentMethodInput } from '@alacak-takip/shared';
import { useQuery } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';

import { DrilldownChips } from '../_components/filters/drilldown-chips';
import { DateRangeError, ListFilterFields } from '../_components/filters/list-filter-fields';
import { Pagination } from '../_components/pagination';
import { searchCollections } from '@/lib/collection-api';
import { getApiErrorMessage } from '@/lib/errors';
import { useDrilldown } from '@/lib/drilldown';
import { useListFilters } from '@/lib/list-filters';
import { formatMinorUnits } from '@/lib/money-format';

const PAYMENT_METHOD_LABELS: Record<PaymentMethodInput, string> = {
  CASH: 'Nakit',
  TRANSFER: 'Havale',
  EFT: 'EFT',
  CREDIT_CARD: 'Kredi Kartı',
  CHEQUE: 'Çek',
  PROMISSORY_NOTE: 'Senet',
  OTHER: 'Diğer',
};

type CancelledFilter = '' | 'active' | 'cancelled';

export default function CollectionsPage() {
  const searchParams = useSearchParams();
  // Dashboard links open the non-cancelled payments (?cancelled=false), the
  // set its collection figures add up.
  const [cancelledFilter, setCancelledFilter] = useState<CancelledFilter>(() => {
    const c = searchParams.get('cancelled');
    return c === 'false' ? 'active' : c === 'true' ? 'cancelled' : '';
  });
  const [page, setPage] = useState(1);
  const pageSize = 20;
  const { filters, setFilters, rangeInvalid } = useListFilters(() => setPage(1));
  const { drilldown, clear } = useDrilldown();
  // From the dashboard: who posted it, and the Alacak Türü of the file (§4).
  const staff = { ...(drilldown.staffId ? { staffId: drilldown.staffId } : {}), ...(drilldown.type ? { type: drilldown.type } : {}) };

  const cancelled = cancelledFilter === 'active' ? false : cancelledFilter === 'cancelled' ? true : undefined;

  const query = useQuery({
    queryKey: ['collections', { cancelled, ...filters, ...staff, page, pageSize }],
    queryFn: () => searchCollections({ ...filters, ...staff, ...(cancelled !== undefined ? { cancelled } : {}), page, pageSize }),
    enabled: !rangeInvalid,
  });

  const isForbidden = isAxiosError(query.error) && query.error.response?.status === 403;

  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-xl font-semibold text-slate-900">Tahsilatlar</h1>

      <div className="flex flex-wrap items-end gap-4 rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-slate-600">Durum</span>
          <select
            value={cancelledFilter}
            onChange={(e) => {
              setCancelledFilter(e.target.value as CancelledFilter);
              setPage(1);
            }}
            className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
          >
            <option value="">Tümü</option>
            <option value="active">Aktif</option>
            <option value="cancelled">İptal Edilmiş</option>
          </select>
        </label>
        <ListFilterFields idPrefix="collections" filters={filters} onChange={setFilters} dateLabel="Ödeme tarihi" />
      </div>
      {rangeInvalid && <DateRangeError />}
      <DrilldownChips drilldown={staff} onClear={(key) => { clear(key); setPage(1); }} />

      {!rangeInvalid && query.isPending && <p className="text-sm text-slate-500">Yükleniyor…</p>}
      {query.isError && isForbidden && <p className="text-sm text-slate-500">Bu rol için tahsilat verisine erişim bulunmuyor.</p>}
      {query.isError && !isForbidden && (
        <p role="alert" className="text-sm text-red-600">
          {getApiErrorMessage(query.error, 'Tahsilatlar yüklenemedi.')}
        </p>
      )}

      {query.isSuccess && (
        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-3">Makbuz No</th>
                <th className="px-4 py-3">Hasta Adı</th>
                <th className="px-4 py-3">Tarih</th>
                <th className="px-4 py-3">Tutar</th>
                <th className="px-4 py-3">Yöntem</th>
                <th className="px-4 py-3">Durum</th>
                <th className="px-4 py-3">Dosya</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {query.data.items.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-6 text-center text-slate-500">
                    Kayıt bulunamadı.
                  </td>
                </tr>
              ) : (
                query.data.items.map((collection) => (
                  <tr key={collection.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3 font-medium text-slate-900">{collection.receiptNo}</td>
                    <td className="px-4 py-3 font-medium text-slate-800">
                      <Link href={`/customers/${collection.customerId}`} className="underline-offset-2 hover:underline">
                        {collection.customerName}
                      </Link>
                    </td>
                    <td className="px-4 py-3 text-slate-500">{new Date(collection.paidAt).toLocaleDateString('tr-TR')}</td>
                    <td className="px-4 py-3 text-slate-700">{formatMinorUnits(collection.amount, collection.currency)}</td>
                    <td className="px-4 py-3 text-slate-500">
                      {PAYMENT_METHOD_LABELS[collection.method]}
                      {collection.isDownPayment ? ' (Peşinat)' : ''}
                    </td>
                    <td className="px-4 py-3">
                      {collection.cancelledAt ? (
                        <span className="rounded-full bg-red-100 px-2.5 py-0.5 text-xs font-medium text-red-800">İptal Edildi</span>
                      ) : (
                        <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-medium text-emerald-800">Aktif</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <Link href={`/files/${collection.fileId}`} className="font-mono text-slate-600 underline-offset-2 hover:underline">
                        {collection.fileNo}
                      </Link>
                    </td>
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
