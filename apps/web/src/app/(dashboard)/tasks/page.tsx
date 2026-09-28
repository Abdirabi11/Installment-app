'use client';

import type { TaskStatusInput } from '@alacak-takip/shared';
import { taskStatusSchema } from '@alacak-takip/shared';
import { useQuery } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import Link from 'next/link';
import { useState } from 'react';

import { TaskDialog } from '../_components/crm/task-dialog';
import { TaskStatusActions } from '../_components/crm/task-status-actions';
import { Pagination } from '../_components/pagination';
import { getApiErrorMessage } from '@/lib/errors';
import { PRIORITY_LABELS, TASK_STATUS_LABELS, TASK_STATUS_STYLES, TASK_TYPE_LABELS } from '@/lib/crm-labels';
import { searchTasks } from '@/lib/task-api';

export default function TasksPage() {
  const [creating, setCreating] = useState(false);
  const [status, setStatus] = useState<TaskStatusInput | ''>('OPEN');
  const [page, setPage] = useState(1);
  const pageSize = 20;

  const query = useQuery({
    queryKey: ['tasks', { status, page, pageSize }],
    queryFn: () => searchTasks({ ...(status ? { status } : {}), page, pageSize }),
  });

  const isForbidden = isAxiosError(query.error) && query.error.response?.status === 403;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold text-slate-900">Görevler</h1>
        <button type="button" onClick={() => setCreating(true)} className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800">
          Yeni Görev
        </button>
      </div>

      <div className="flex items-end gap-4 rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-slate-600">Durum</span>
          <select
            value={status}
            onChange={(e) => {
              setStatus(e.target.value as TaskStatusInput | '');
              setPage(1);
            }}
            className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
          >
            <option value="">Tümü</option>
            {taskStatusSchema.options.map((s) => (
              <option key={s} value={s}>
                {TASK_STATUS_LABELS[s]}
              </option>
            ))}
          </select>
        </label>
      </div>

      {query.isPending && <p className="text-sm text-slate-500">Yükleniyor…</p>}
      {query.isError && isForbidden && <p className="text-sm text-slate-500">Bu rol için görev verisine erişim bulunmuyor.</p>}
      {query.isError && !isForbidden && (
        <p role="alert" className="text-sm text-red-600">
          {getApiErrorMessage(query.error, 'Görevler yüklenemedi.')}
        </p>
      )}

      {query.isSuccess && (
        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-3">Tür</th>
                <th className="px-4 py-3">Vade</th>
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
                    Kayıt bulunamadı.
                  </td>
                </tr>
              ) : (
                query.data.items.map((task) => (
                  <tr key={task.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3 font-medium text-slate-900">{TASK_TYPE_LABELS[task.type]}</td>
                    <td className="px-4 py-3 text-slate-500">{new Date(task.dueDate).toLocaleDateString('tr-TR')}</td>
                    <td className="px-4 py-3 text-slate-500">{PRIORITY_LABELS[task.priority]}</td>
                    <td className="px-4 py-3">
                      <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${TASK_STATUS_STYLES[task.status]}`}>
                        {TASK_STATUS_LABELS[task.status]}
                      </span>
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
      {creating && <TaskDialog onClose={() => setCreating(false)} />}
    </div>
  );
}
