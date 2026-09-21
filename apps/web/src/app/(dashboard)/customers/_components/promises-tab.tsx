'use client';

import type { ChannelInput } from '@alacak-takip/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';

import { Pagination } from '../../_components/pagination';
import { getApiErrorMessage } from '@/lib/errors';
import { formatMinorUnits } from '@/lib/money-format';
import { searchPromises } from '@/lib/promise-api';
import type { PaymentPromise } from '@/lib/promise-types';

const CHANNEL_LABELS: Record<ChannelInput, string> = {
  PHONE: 'Telefon',
  WHATSAPP: 'WhatsApp',
  SMS: 'SMS',
  EMAIL: 'E-posta',
  IN_PERSON: 'Yüz Yüze',
  OTHER: 'Diğer',
};

const STATUS_LABELS: Record<PaymentPromise['status'], string> = {
  PENDING: 'Bekliyor',
  KEPT: 'Tutuldu',
  PARTIALLY_KEPT: 'Kısmen Tutuldu',
  BROKEN: 'Bozuldu',
  CANCELLED: 'İptal Edildi',
};

export function PromisesTab({ customerId }: { customerId: string }) {
  const [page, setPage] = useState(1);
  const pageSize = 10;

  const query = useQuery({
    queryKey: ['promises', { customerId, page, pageSize }],
    queryFn: () => searchPromises({ customerId, page, pageSize }),
  });

  return (
    <div className="flex flex-col gap-4">
      {query.isPending && <p className="text-sm text-slate-500">Yükleniyor…</p>}
      {query.isError && (
        <p role="alert" className="text-sm text-red-600">
          {getApiErrorMessage(query.error, 'Ödeme sözleri yüklenemedi.')}
        </p>
      )}

      {query.isSuccess && (
        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-3">Görüşme Tarihi</th>
                <th className="px-4 py-3">Söz Tarihi</th>
                <th className="px-4 py-3">Tutar</th>
                <th className="px-4 py-3">Kanal</th>
                <th className="px-4 py-3">Durum</th>
                <th className="px-4 py-3">Not</th>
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
                query.data.items.map((promise) => (
                  <tr key={promise.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3 text-slate-500">{new Date(promise.interviewAt).toLocaleDateString('tr-TR')}</td>
                    <td className="px-4 py-3 font-medium text-slate-900">{new Date(promise.promisedAt).toLocaleDateString('tr-TR')}</td>
                    <td className="px-4 py-3 text-slate-700">{formatMinorUnits(promise.amount, promise.currency)}</td>
                    <td className="px-4 py-3 text-slate-500">{CHANNEL_LABELS[promise.channel]}</td>
                    <td className="px-4 py-3 text-slate-500">{STATUS_LABELS[promise.status]}</td>
                    <td className="px-4 py-3 text-slate-500">{promise.note ?? '—'}</td>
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
