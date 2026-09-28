'use client';

import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';

import { Pagination } from '../../_components/pagination';
import type { PickedCustomer } from '../../_components/crm/customer-picker';
import { TaskDialog } from '../../_components/crm/task-dialog';
import { TaskStatusActions } from '../../_components/crm/task-status-actions';

import { PRIORITY_LABELS, TASK_STATUS_LABELS, TASK_STATUS_STYLES, TASK_TYPE_LABELS } from '@/lib/crm-labels';
import { describeApiError } from '@/lib/errors';
import { searchTasks } from '@/lib/task-api';

export function TasksTab({ customer }: { customer: PickedCustomer }) {
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const pageSize = 20;
  const query = useQuery({
    queryKey: ['tasks', { customerId: customer.id, page, pageSize }],
    queryFn: () => searchTasks({ customerId: customer.id, page, pageSize }),
  });

  return (
    <div className="flex flex-col gap-4">
      <div className="flex justify-end">
        <button type="button" onClick={() => setCreating(true)} className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800">
          Görev Ekle
        </button>
      </div>
      {query.isPending && <p className="text-sm text-slate-500">Yükleniyor…</p>}
      {query.isError && (
        <p role="alert" className="text-sm text-red-600">
          {describeApiError(query.error, {}, 'Görevler yüklenemedi.')}
        </p>
      )}
      {query.isSuccess && (
        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-3">Tarih</th>
                <th className="px-4 py-3">Tür</th>
                <th className="px-4 py-3">Öncelik</th>
                <th className="px-4 py-3">Durum</th>
                <th className="px-4 py-3">Dosya</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {query.data.items.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-6 text-center text-slate-500">
                    Görev yok.
                  </td>
                </tr>
              ) : (
                query.data.items.map((task) => (
                  <tr key={task.id}>
                    <td className="whitespace-nowrap px-4 py-3 text-slate-700">{new Date(task.dueDate).toLocaleDateString('tr-TR')}</td>
                    <td className="px-4 py-3 text-slate-700">
                      {TASK_TYPE_LABELS[task.type]}
                      {task.autoCreated && <span className="ml-1 text-xs text-slate-400">(otomatik)</span>}
                    </td>
                    <td className="px-4 py-3 text-slate-500">{PRIORITY_LABELS[task.priority]}</td>
                    <td className="px-4 py-3">
                      <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${TASK_STATUS_STYLES[task.status]}`}>{TASK_STATUS_LABELS[task.status]}</span>
                    </td>
                    <td className="px-4 py-3">
                      <Link href={`/files/${task.fileId}`} className="text-slate-600 underline-offset-2 hover:underline">
                        Dosyayı Aç
                      </Link>
                    </td>
                    <td className="px-4 py-3">
                      <TaskStatusActions task={task} />
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
          <Pagination page={query.data.page} pageSize={query.data.pageSize} total={query.data.total} onPageChange={setPage} />
        </div>
      )}
      {creating && <TaskDialog customer={customer} onClose={() => setCreating(false)} />}
    </div>
  );
}
