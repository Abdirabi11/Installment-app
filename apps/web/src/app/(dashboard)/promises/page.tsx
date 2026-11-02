'use client';

import type { PromiseStatusInput } from '@alacak-takip/shared';
import { useQuery } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import { useState } from 'react';

import { PlusIcon } from '../_components/crm/icons';
import { PromiseDialog } from '../_components/crm/promise-dialog';
import { PromiseAutoStatusAlert, PromiseList } from '../_components/crm/promise-list';
import { Segmented } from '../_components/crm/segmented';
import { PrimaryButton } from '../_components/crm/ui';
import { DateRangeError, ListFilterFields } from '../_components/filters/list-filter-fields';
import { Pagination } from '../_components/pagination';
import { PROMISE_FILTERS } from '../customers/_components/promises-tab';

import { describeApiError } from '@/lib/errors';
import { useListFilters } from '@/lib/list-filters';
import { canAddInteraction } from '@/lib/permissions';
import { searchPromises } from '@/lib/promise-api';
import { useAuthStore } from '@/store/auth.store';

export default function PromisesPage() {
  const [status, setStatus] = useState<PromiseStatusInput | 'ALL'>('PENDING');
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const mayAdd = canAddInteraction(useAuthStore((s) => s.user?.role));
  const pageSize = 20;
  const { filters, setFilters, rangeInvalid } = useListFilters(() => setPage(1));
  const query = useQuery({
    queryKey: ['promises', { status, ...filters, page, pageSize }],
    queryFn: () => searchPromises({ ...filters, ...(status !== 'ALL' ? { status } : {}), page, pageSize }),
    enabled: !rangeInvalid,
  });
  const isForbidden = isAxiosError(query.error) && query.error.response?.status === 403;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Ödeme Sözleri</h1>
          <p className="mt-1 text-sm text-slate-500">Müşterilerin verdiği ödeme sözleri ve sistemin değerlendirmesi.</p>
        </div>
        {mayAdd && (
          <PrimaryButton type="button" onClick={() => setCreating(true)}>
            <PlusIcon className="h-4 w-4" /> Yeni Ödeme Sözü
          </PrimaryButton>
        )}
      </div>
      <PromiseAutoStatusAlert />
      <Segmented label="Söz durumu" value={status} options={PROMISE_FILTERS} onChange={(v) => { setStatus(v); setPage(1); }} />
      <div className="flex flex-wrap items-end gap-4 rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <ListFilterFields idPrefix="promises" filters={filters} onChange={setFilters} dateLabel="Söz verilen tarih" />
      </div>
      {rangeInvalid && <DateRangeError />}
      {!rangeInvalid && query.isPending && <p className="text-sm text-slate-500">Yükleniyor…</p>}
      {query.isError && isForbidden && <p className="text-sm text-slate-500">Bu rol için ödeme sözü verisine erişim bulunmuyor.</p>}
      {query.isError && !isForbidden && (
        <p role="alert" className="text-sm text-red-600">
          {describeApiError(query.error, {}, 'Ödeme sözleri yüklenemedi.')}
        </p>
      )}
      {query.isSuccess && query.data.items.length === 0 && (
        <p className="rounded-2xl border border-dashed border-slate-300 bg-slate-50/50 px-6 py-10 text-center text-sm text-slate-500">Bu filtrede ödeme sözü yok.</p>
      )}
      {query.isSuccess && query.data.items.length > 0 && (
        <>
          <PromiseList promises={query.data.items} showCustomer />
          {query.data.total > pageSize && <Pagination page={query.data.page} pageSize={query.data.pageSize} total={query.data.total} onPageChange={setPage} />}
        </>
      )}
      {creating && <PromiseDialog onClose={() => setCreating(false)} />}
    </div>
  );
}
