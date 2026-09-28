'use client';

import type { PromiseStatusInput } from '@alacak-takip/shared';
import { promiseStatusSchema } from '@alacak-takip/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import Link from 'next/link';
import { useState } from 'react';

import { PromiseDialog } from '../_components/crm/promise-dialog';
import { PromiseStatusCell } from '../_components/crm/promise-status';
import { Pagination } from '../_components/pagination';
import { ReasonAction } from '../_components/reason-action';
import { getApiErrorMessage } from '@/lib/errors';
import { formatMinorUnits } from '@/lib/money-format';
import { CHANNEL_LABELS, CRM_ERROR_MESSAGES, PROMISE_STATUS_LABELS as STATUS_LABELS } from '@/lib/crm-labels';
import { cancelPromise, searchPromises } from '@/lib/promise-api';

export default function PromisesPage() {
  const queryClient = useQueryClient();
  const [creating, setCreating] = useState(false);
  const [status, setStatus] = useState<PromiseStatusInput | ''>('PENDING');
  const [page, setPage] = useState(1);
  const pageSize = 20;

  const query = useQuery({
    queryKey: ['promises', { status, page, pageSize }],
    queryFn: () => searchPromises({ ...(status ? { status } : {}), page, pageSize }),
  });

  const isForbidden = isAxiosError(query.error) && query.error.response?.status === 403;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold text-slate-900">Ödeme Sözleri</h1>
        <button type="button" onClick={() => setCreating(true)} className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800">
          Yeni Ödeme Sözü
        </button>
      </div>

      <div className="flex items-end gap-4 rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-slate-600">Durum</span>
          <select
            value={status}
            onChange={(e) => {
              setStatus(e.target.value as PromiseStatusInput | '');
              setPage(1);
            }}
            className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
          >
            <option value="">Tümü</option>
            {promiseStatusSchema.options.map((s) => (
              <option key={s} value={s}>
                {STATUS_LABELS[s]}
              </option>
            ))}
          </select>
        </label>
      </div>

      {query.isPending && <p className="text-sm text-slate-500">Yükleniyor…</p>}
      {query.isError && isForbidden && <p className="text-sm text-slate-500">Bu rol için ödeme sözü verisine erişim bulunmuyor.</p>}
      {query.isError && !isForbidden && (
        <p role="alert" className="text-sm text-red-600">
          {getApiErrorMessage(query.error, 'Ödeme sözleri yüklenemedi.')}
        </p>
      )}

      {query.isSuccess && (
        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-3">Söz Tarihi</th>
                <th className="px-4 py-3">Tutar</th>
                <th className="px-4 py-3">Tahsil Edilen</th>
                <th className="px-4 py-3">Kanal</th>
                <th className="px-4 py-3">Durum</th>
                <th className="px-4 py-3">Müşteri</th>
                <th className="px-4 py-3" />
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
                query.data.items.map((promise) => (
                  <tr key={promise.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3 font-medium text-slate-900">{new Date(promise.promisedAt).toLocaleDateString('tr-TR')}</td>
                    <td className="px-4 py-3 text-slate-700">{formatMinorUnits(promise.amount, promise.currency)}</td>
                    <td className="px-4 py-3 text-slate-500">{formatMinorUnits(promise.keptAmount, promise.currency)}</td>
                    <td className="px-4 py-3 text-slate-500">{CHANNEL_LABELS[promise.channel]}</td>
                    <td className="px-4 py-3">
                      <PromiseStatusCell promise={promise} />
                    </td>
                    <td className="px-4 py-3">
                      <Link href={`/customers/${promise.customerId}`} className="text-slate-600 underline-offset-2 hover:underline">
                        Müşteriyi Aç
                      </Link>
                    </td>
                    <td className="px-4 py-3 text-right">
                      {promise.status === 'PENDING' && (
                        <ReasonAction
                          label="İptal Et"
                          title="Ödeme sözünü iptal et"
                          description="Söz değerlendirmeye alınmaz. Tahsil edilmemiş bir söz için “bozuldu” sonucunu sistem söz tarihinde kendisi verir."
                          confirmLabel="Sözü İptal Et"
                          tone="danger"
                          run={(reason, key) => cancelPromise(promise.id, reason, key)}
                          onSuccess={() => void queryClient.invalidateQueries({ queryKey: ['promises'] })}
                          errorMessages={CRM_ERROR_MESSAGES}
                        />
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
          <Pagination page={query.data.page} pageSize={query.data.pageSize} total={query.data.total} onPageChange={setPage} />
        </div>
      )}
      {creating && <PromiseDialog onClose={() => setCreating(false)} />}
    </div>
  );
}
