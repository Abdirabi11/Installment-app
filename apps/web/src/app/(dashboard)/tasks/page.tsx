'use client';

import type { TaskStatusInput, TaskTypeInput } from '@alacak-takip/shared';
import { taskStatusSchema } from '@alacak-takip/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import Link from 'next/link';
import { useState } from 'react';

import { Pagination } from '../_components/pagination';
import { getApiErrorMessage } from '@/lib/errors';
import { useKeyedIdempotency } from '@/lib/idempotency';
import { searchTasks, updateTask } from '@/lib/task-api';
import type { Task } from '@/lib/task-types';

const TASK_TYPE_LABELS: Record<TaskTypeInput, string> = {
  OVERDUE_CALL: 'Gecikmiş Arama',
  PROMISE_FOLLOWUP: 'Söz Takibi',
  DOCUMENT_REQUEST: 'Belge Talebi',
  LEGAL_PREP: 'Hukuki Hazırlık',
  OTHER: 'Diğer',
};

const TASK_STATUS_LABELS: Record<TaskStatusInput, string> = {
  OPEN: 'Açık',
  IN_PROGRESS: 'Devam Ediyor',
  DONE: 'Tamamlandı',
  CANCELLED: 'İptal',
};

const TASK_STATUS_STYLES: Record<TaskStatusInput, string> = {
  OPEN: 'bg-amber-100 text-amber-800',
  IN_PROGRESS: 'bg-sky-100 text-sky-800',
  DONE: 'bg-emerald-100 text-emerald-800',
  CANCELLED: 'bg-slate-100 text-slate-400',
};

const PRIORITY_LABELS: Record<Task['priority'], string> = {
  LOW: 'Düşük',
  NORMAL: 'Normal',
  HIGH: 'Yüksek',
  URGENT: 'Acil',
};

export default function TasksPage() {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<TaskStatusInput | ''>('OPEN');
  const [page, setPage] = useState(1);
  const pageSize = 20;

  const query = useQuery({
    queryKey: ['tasks', { status, page, pageSize }],
    queryFn: () => searchTasks({ ...(status ? { status } : {}), page, pageSize }),
  });

  // A key per task row while its "done" is in flight (INV-13).
  const { keyFor, release } = useKeyedIdempotency();

  const doneMutation = useMutation({
    mutationFn: (taskId: string) => updateTask(taskId, { status: 'DONE' }, keyFor(taskId)),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['tasks'] });
    },
    onSettled: (_data, _error, taskId) => {
      release(taskId);
    },
  });

  const isForbidden = isAxiosError(query.error) && query.error.response?.status === 403;

  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-xl font-semibold text-slate-900">Görevler</h1>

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
                    <td className="px-4 py-3 text-right">
                      {(task.status === 'OPEN' || task.status === 'IN_PROGRESS') && (
                        <button
                          type="button"
                          onClick={() => doneMutation.mutate(task.id)}
                          disabled={doneMutation.isPending}
                          className="text-sm font-medium text-emerald-700 underline-offset-2 hover:underline disabled:opacity-50"
                        >
                          Tamamlandı Olarak İşaretle
                        </button>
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
    </div>
  );
}
