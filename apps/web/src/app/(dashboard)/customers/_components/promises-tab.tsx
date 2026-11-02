'use client';

import type { PromiseStatusInput } from '@alacak-takip/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';

import { Pagination } from '../../_components/pagination';
import type { PickedCustomer } from '../../_components/crm/customer-picker';
import { PlusIcon } from '../../_components/crm/icons';
import { PromiseDialog } from '../../_components/crm/promise-dialog';
import { PromiseAutoStatusAlert, PromiseList } from '../../_components/crm/promise-list';
import { Segmented } from '../../_components/crm/segmented';
import { PrimaryButton } from '../../_components/crm/ui';

import { describeApiError } from '@/lib/errors';
import { canAddInteraction } from '@/lib/permissions';
import { searchPromises } from '@/lib/promise-api';
import { useAuthStore } from '@/store/auth.store';

export const PROMISE_FILTERS: ReadonlyArray<{ value: PromiseStatusInput | 'ALL'; label: string }> = [
  { value: 'ALL', label: 'Tümü' },
  { value: 'PENDING', label: 'Bekleyen' },
  { value: 'KEPT', label: 'Tutulan' },
  { value: 'PARTIALLY_KEPT', label: 'Kısmen' },
  { value: 'BROKEN', label: 'Bozulan' },
  { value: 'CANCELLED', label: 'İptal' },
];

export function PromisesTab({ customer }: { customer: PickedCustomer }) {
  const mayAdd = canAddInteraction(useAuthStore((s) => s.user?.role));
  const [status, setStatus] = useState<PromiseStatusInput | 'ALL'>('ALL');
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const pageSize = 10;
  const query = useQuery({
    queryKey: ['promises', { customerId: customer.id, status, page, pageSize }],
    queryFn: () => searchPromises({ customerId: customer.id, ...(status !== 'ALL' ? { status } : {}), page, pageSize }),
  });

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Segmented label="Söz durumu" value={status} options={PROMISE_FILTERS} onChange={(v) => { setStatus(v); setPage(1); }} />
        {mayAdd && (
          <PrimaryButton type="button" onClick={() => setCreating(true)}>
            <PlusIcon className="h-4 w-4" /> Ödeme Sözü Ekle
          </PrimaryButton>
        )}
      </div>
      <PromiseAutoStatusAlert />
      {query.isPending && <p className="text-sm text-slate-500">Yükleniyor…</p>}
      {query.isError && (
        <p role="alert" className="text-sm text-red-600">
          {describeApiError(query.error, {}, 'Ödeme sözleri yüklenemedi.')}
        </p>
      )}
      {query.isSuccess && query.data.items.length === 0 && (
        <p className="rounded-2xl border border-dashed border-slate-300 bg-slate-50/50 px-6 py-10 text-center text-sm text-slate-500">Bu filtrede ödeme sözü yok.</p>
      )}
      {query.isSuccess && query.data.items.length > 0 && (
        <>
          <PromiseList promises={query.data.items} />
          {query.data.total > pageSize && <Pagination page={query.data.page} pageSize={query.data.pageSize} total={query.data.total} onPageChange={setPage} />}
        </>
      )}
      {creating && <PromiseDialog customer={customer} onClose={() => setCreating(false)} />}
    </div>
  );
}
