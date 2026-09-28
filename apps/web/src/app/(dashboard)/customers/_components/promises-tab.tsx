'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { Pagination } from '../../_components/pagination';
import type { PickedCustomer } from '../../_components/crm/customer-picker';
import { PromiseDialog } from '../../_components/crm/promise-dialog';
import { PromiseStatusCell } from '../../_components/crm/promise-status';
import { ReasonAction } from '../../_components/reason-action';

import { CHANNEL_LABELS, CRM_ERROR_MESSAGES } from '@/lib/crm-labels';
import { describeApiError } from '@/lib/errors';
import { formatMinorUnits } from '@/lib/money-format';
import { cancelPromise, searchPromises } from '@/lib/promise-api';

export function PromisesTab({ customer }: { customer: PickedCustomer }) {
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const pageSize = 10;

  const query = useQuery({
    queryKey: ['promises', { customerId: customer.id, page, pageSize }],
    queryFn: () => searchPromises({ customerId: customer.id, page, pageSize }),
  });

  return (
    <div className="flex flex-col gap-4">
      <div className="flex justify-end">
        <button type="button" onClick={() => setCreating(true)} className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800">
          Ödeme Sözü Ekle
        </button>
      </div>
      {query.isPending && <p className="text-sm text-slate-500">Yükleniyor…</p>}
      {query.isError && (
        <p role="alert" className="text-sm text-red-600">
          {describeApiError(query.error, {}, 'Ödeme sözleri yüklenemedi.')}
        </p>
      )}

      {query.isSuccess && (
        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-3">Görüşme</th>
                  <th className="px-4 py-3">Söz Tarihi</th>
                  <th className="px-4 py-3">Tutar</th>
                  <th className="px-4 py-3">Kanal</th>
                  <th className="px-4 py-3">Durum</th>
                  <th className="px-4 py-3">Not</th>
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
                      <td className="whitespace-nowrap px-4 py-3 text-slate-500">{new Date(promise.interviewAt).toLocaleDateString('tr-TR')}</td>
                      <td className="whitespace-nowrap px-4 py-3 font-medium text-slate-900">{new Date(promise.promisedAt).toLocaleDateString('tr-TR')}</td>
                      <td className="whitespace-nowrap px-4 py-3 text-slate-700">{formatMinorUnits(promise.amount, promise.currency)}</td>
                      <td className="px-4 py-3 text-slate-500">{CHANNEL_LABELS[promise.channel]}</td>
                      <td className="px-4 py-3">
                        <PromiseStatusCell promise={promise} />
                      </td>
                      <td className="max-w-xs px-4 py-3 text-slate-500">{promise.note ?? '—'}</td>
                      <td className="px-4 py-3 text-right">
                        {promise.status === 'PENDING' && (
                          <ReasonAction
                            label="İptal Et"
                            title="Ödeme sözünü iptal et"
                            description="Söz değerlendirmeye alınmaz. Müşteri sözünü geri aldıysa veya yanlış kaydedildiyse kullanın; tahsil edilmemiş bir söz için “bozuldu” sonucunu sistem söz tarihinde kendisi verir."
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
          </div>
          <Pagination page={query.data.page} pageSize={query.data.pageSize} total={query.data.total} onPageChange={setPage} />
        </div>
      )}
      {creating && <PromiseDialog customer={customer} onClose={() => setCreating(false)} />}
    </div>
  );
}
