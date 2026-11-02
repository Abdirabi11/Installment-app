'use client';

import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';

import type { PickedCustomer } from '../../_components/crm/customer-picker';
import { PlusIcon } from '../../_components/crm/icons';
import { TaskDialog } from '../../_components/crm/task-dialog';
import { TaskList } from '../../_components/crm/task-list';
import { PrimaryButton } from '../../_components/crm/ui';

import { describeApiError } from '@/lib/errors';
import { canAddInteraction } from '@/lib/permissions';
import { searchTasks } from '@/lib/task-api';
import { useAuthStore } from '@/store/auth.store';

export function TasksTab({ customer }: { customer: PickedCustomer }) {
  const mayAdd = canAddInteraction(useAuthStore((s) => s.user?.role));
  const [creating, setCreating] = useState(false);
  const query = useQuery({
    queryKey: ['tasks', { customerId: customer.id, page: 1, pageSize: 100 }],
    queryFn: () => searchTasks({ customerId: customer.id, page: 1, pageSize: 100 }),
  });

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-slate-500">Bu müşteri için planlanan takip işleri. Başla / Tamamla tek tıkla.</p>
        {mayAdd && (
          <PrimaryButton type="button" onClick={() => setCreating(true)}>
            <PlusIcon className="h-4 w-4" /> Görev Ekle
          </PrimaryButton>
        )}
      </div>
      {query.isPending && <p className="text-sm text-slate-500">Yükleniyor…</p>}
      {query.isError && (
        <p role="alert" className="text-sm text-red-600">
          {describeApiError(query.error, {}, 'Görevler yüklenemedi.')}
        </p>
      )}
      {query.isSuccess && query.data.items.length === 0 && (
        <p className="rounded-2xl border border-dashed border-slate-300 bg-slate-50/50 px-6 py-10 text-center text-sm text-slate-500">Bu müşteri için görev yok.</p>
      )}
      {query.isSuccess && query.data.items.length > 0 && <TaskList tasks={query.data.items} />}
      {creating && <TaskDialog customer={customer} onClose={() => setCreating(false)} />}
    </div>
  );
}
