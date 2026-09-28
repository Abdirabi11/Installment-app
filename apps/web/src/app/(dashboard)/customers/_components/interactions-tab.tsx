'use client';

import type { ChannelInput } from '@alacak-takip/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';

import { Pagination } from '../../_components/pagination';
import type { PickedCustomer } from '../../_components/crm/customer-picker';
import { InteractionDialog } from '../../_components/crm/interaction-dialog';
import { PromiseDialog } from '../../_components/crm/promise-dialog';

import { CHANNEL_LABELS, OUTCOME_LABELS, OUTCOME_STYLES } from '@/lib/crm-labels';
import { describeApiError } from '@/lib/errors';
import { searchInteractions } from '@/lib/interaction-api';

// The customer's contact history (newest first) and "log a contact".
export function InteractionsTab({ customer }: { customer: PickedCustomer }) {
  const [page, setPage] = useState(1);
  const [logging, setLogging] = useState(false);
  const [promiseFrom, setPromiseFrom] = useState<{ channel: ChannelInput; fileId: string } | null>(null);
  const pageSize = 20;
  const query = useQuery({
    queryKey: ['interactions', { customerId: customer.id, page, pageSize }],
    queryFn: () => searchInteractions({ customerId: customer.id, page, pageSize }),
  });

  return (
    <div className="flex flex-col gap-4">
      <div className="flex justify-end">
        <button type="button" onClick={() => setLogging(true)} className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800">
          Görüşme Kaydet
        </button>
      </div>

      {query.isPending && <p className="text-sm text-slate-500">Yükleniyor…</p>}
      {query.isError && (
        <p role="alert" className="text-sm text-red-600">
          {describeApiError(query.error, {}, 'Görüşmeler yüklenemedi.')}
        </p>
      )}
      {query.isSuccess && query.data.items.length === 0 && (
        <p className="rounded-lg border border-dashed border-slate-300 bg-slate-50 p-6 text-center text-sm text-slate-500">Henüz görüşme kaydı yok.</p>
      )}
      {query.isSuccess && query.data.items.length > 0 && (
        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
          <ol className="divide-y divide-slate-100">
            {query.data.items.map((i) => (
              <li key={i.id} className="flex flex-col gap-1 px-4 py-3 text-sm sm:flex-row sm:items-start sm:gap-4">
                <div className="w-40 shrink-0 text-slate-500">
                  {new Date(i.occurredAt).toLocaleString('tr-TR', { dateStyle: 'short', timeStyle: 'short' })}
                  <div className="text-xs">{CHANNEL_LABELS[i.channel]}</div>
                </div>
                <div className="flex-1">
                  <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${OUTCOME_STYLES[i.outcome]}`}>{OUTCOME_LABELS[i.outcome]}</span>
                  {i.note && <p className="mt-1 whitespace-pre-line text-slate-700">{i.note}</p>}
                </div>
                <div className="shrink-0 text-xs text-slate-500">{i.userName ?? '—'}</div>
              </li>
            ))}
          </ol>
          <Pagination page={query.data.page} pageSize={query.data.pageSize} total={query.data.total} onPageChange={setPage} />
        </div>
      )}

      {logging && (
        <InteractionDialog
          customer={customer}
          onClose={() => setLogging(false)}
          onPromiseGiven={(ctx) => {
            setLogging(false);
            setPromiseFrom(ctx);
          }}
        />
      )}
      {promiseFrom && (
        <PromiseDialog
          customer={customer}
          initialChannel={promiseFrom.channel}
          initialFileId={promiseFrom.fileId}
          onClose={() => setPromiseFrom(null)}
        />
      )}
    </div>
  );
}
