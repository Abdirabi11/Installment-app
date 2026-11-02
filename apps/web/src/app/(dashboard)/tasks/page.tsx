'use client';

import type { TaskStatusInput } from '@alacak-takip/shared';
import { useQuery } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import { useState } from 'react';

import { PlusIcon } from '../_components/crm/icons';
import { Segmented } from '../_components/crm/segmented';
import { TaskDialog } from '../_components/crm/task-dialog';
import { TaskList } from '../_components/crm/task-list';
import { PrimaryButton } from '../_components/crm/ui';
import { DateRangeError, ListFilterFields } from '../_components/filters/list-filter-fields';

import { describeApiError } from '@/lib/errors';
import { useListFilters } from '@/lib/list-filters';
import { canAddInteraction } from '@/lib/permissions';
import { searchTasks } from '@/lib/task-api';
import { useAuthStore } from '@/store/auth.store';

const FILTERS: ReadonlyArray<{ value: TaskStatusInput | 'ALL'; label: string }> = [
  { value: 'ALL', label: 'Tümü' },
  { value: 'OPEN', label: 'Açık' },
  { value: 'IN_PROGRESS', label: 'Devam Eden' },
  { value: 'DONE', label: 'Tamamlanan' },
  { value: 'CANCELLED', label: 'İptal' },
];

export default function TasksPage() {
  const [status, setStatus] = useState<TaskStatusInput | 'ALL'>('ALL');
  const [creating, setCreating] = useState(false);
  const mayAdd = canAddInteraction(useAuthStore((s) => s.user?.role));
  const { filters, setFilters, rangeInvalid } = useListFilters();
  const query = useQuery({
    queryKey: ['tasks', { status, ...filters, page: 1, pageSize: 100 }],
    queryFn: () => searchTasks({ ...filters, ...(status !== 'ALL' ? { status } : {}), page: 1, pageSize: 100 }),
    enabled: !rangeInvalid,
  });
  const isForbidden = isAxiosError(query.error) && query.error.response?.status === 403;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Görevler</h1>
          <p className="mt-1 text-sm text-slate-500">Gecikmişler önce. Başla ve Tamamla tek tıkla.</p>
        </div>
        {mayAdd && (
          <PrimaryButton type="button" onClick={() => setCreating(true)}>
            <PlusIcon className="h-4 w-4" /> Yeni Görev
          </PrimaryButton>
        )}
      </div>
      <Segmented label="Görev durumu" value={status} options={FILTERS} onChange={setStatus} />
      <div className="flex flex-wrap items-end gap-4 rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <ListFilterFields idPrefix="tasks" filters={filters} onChange={setFilters} dateLabel="Son tarih" />
      </div>
      {rangeInvalid && <DateRangeError />}
      {!rangeInvalid && query.isPending && <p className="text-sm text-slate-500">Yükleniyor…</p>}
      {query.isError && isForbidden && <p className="text-sm text-slate-500">Bu rol için görev verisine erişim bulunmuyor.</p>}
      {query.isError && !isForbidden && (
        <p role="alert" className="text-sm text-red-600">
          {describeApiError(query.error, {}, 'Görevler yüklenemedi.')}
        </p>
      )}
      {query.isSuccess && query.data.items.length === 0 && (
        <p className="rounded-2xl border border-dashed border-slate-300 bg-slate-50/50 px-6 py-10 text-center text-sm text-slate-500">Bu filtrede görev yok.</p>
      )}
      {query.isSuccess && query.data.items.length > 0 && <TaskList tasks={query.data.items} showCustomer />}
      {query.isSuccess && query.data.total > query.data.items.length && (
        <p className="text-xs text-slate-500">İlk {query.data.items.length} görev gösteriliyor (toplam {query.data.total}). Durum, şube veya tarih filtresiyle daraltın.</p>
      )}
      {creating && <TaskDialog onClose={() => setCreating(false)} />}
    </div>
  );
}
