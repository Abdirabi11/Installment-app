'use client';

import type { UpdateTaskInput } from '@alacak-takip/shared';
import { useMutation, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { useState } from 'react';

import { CheckIcon, PlayIcon, XIcon } from './icons';

import { CRM_ERROR_MESSAGES } from '@/lib/crm-labels';
import { describeApiError } from '@/lib/errors';
import { useIdempotencyKey } from '@/lib/idempotency';
import { canAddInteraction, canWorkTask } from '@/lib/permissions';
import { updateTask } from '@/lib/task-api';
import type { Task, TaskSearchResult } from '@/lib/task-types';
import { useAuthStore } from '@/store/auth.store';

type Status = NonNullable<UpdateTaskInput['status']>;

// One-click status moves: OPEN → IN_PROGRESS → DONE (cancel asks once).
// Optimistic: every cached task list shows the new status the moment the
// button is pressed, rolled back if the server refuses, reconciled with the
// server's answer afterwards. One Idempotency-Key per row, renewed after
// each success (the next move is a different request).
export function TaskStatusActions({ task }: { task: Task }) {
  const queryClient = useQueryClient();
  const { key, renew } = useIdempotencyKey();
  const [confirmCancel, setConfirmCancel] = useState(false);
  const user = useAuthStore((s) => s.user);
  // Başla / Tamamla: anyone who manages tasks, or the task's owner
  // (WORK_OWN_TASK — Muhasebe). İptal: managing tasks only (ADD_INTERACTION).
  const mayWork = canWorkTask(user, task);
  const mayCancel = canAddInteraction(user?.role);

  const mutation = useMutation({
    mutationFn: (status: Status) => updateTask(task.id, { status }, key),
    onMutate: async (status) => {
      await queryClient.cancelQueries({ queryKey: ['tasks'] });
      const snapshot = queryClient.getQueriesData<TaskSearchResult>({ queryKey: ['tasks'] });
      queryClient.setQueriesData<TaskSearchResult>({ queryKey: ['tasks'] }, (old) =>
        old ? { ...old, items: old.items.map((t) => (t.id === task.id ? { ...t, status } : t)) } : old,
      );
      return { snapshot };
    },
    onError: (_err, _status, ctx) => {
      for (const [queryKey, data] of ctx?.snapshot ?? []) queryClient.setQueryData(queryKey as QueryKey, data);
    },
    onSuccess: () => {
      renew();
      setConfirmCancel(false);
    },
    onSettled: () => void queryClient.invalidateQueries({ queryKey: ['tasks'] }),
  });

  if (task.status === 'DONE' || task.status === 'CANCELLED' || !mayWork) return null;

  const base =
    'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold shadow-sm transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-1 disabled:opacity-50';
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex flex-wrap items-center justify-end gap-1.5">
        {confirmCancel ? (
          <>
            <span className="text-xs text-slate-600">İptal edilsin mi?</span>
            <button type="button" disabled={mutation.isPending} onClick={() => mutation.mutate('CANCELLED')} className={`${base} bg-red-600 text-white hover:bg-red-700 focus-visible:ring-red-300`}>
              Evet, iptal et
            </button>
            <button type="button" onClick={() => setConfirmCancel(false)} className={`${base} border border-slate-300 bg-white text-slate-700 hover:bg-slate-50`}>
              Vazgeç
            </button>
          </>
        ) : (
          <>
            {task.status === 'OPEN' && (
              <button type="button" disabled={mutation.isPending} onClick={() => mutation.mutate('IN_PROGRESS')} className={`${base} bg-blue-600 text-white hover:bg-blue-700 focus-visible:ring-blue-300`}>
                <PlayIcon className="h-3.5 w-3.5" /> Başla
              </button>
            )}
            <button type="button" disabled={mutation.isPending} onClick={() => mutation.mutate('DONE')} className={`${base} bg-emerald-600 text-white hover:bg-emerald-700 focus-visible:ring-emerald-300`}>
              <CheckIcon className="h-3.5 w-3.5" /> Tamamla
            </button>
            {mayCancel && (
              <button
                type="button"
                disabled={mutation.isPending}
                onClick={() => setConfirmCancel(true)}
                aria-label="Görevi iptal et"
                title="Görevi iptal et"
                className={`${base} border border-slate-200 bg-white px-2 text-slate-500 hover:bg-slate-50 hover:text-slate-700`}
              >
                <XIcon className="h-3.5 w-3.5" />
              </button>
            )}
          </>
        )}
      </div>
      {mutation.isError && <span className="text-xs font-medium text-red-600">{describeApiError(mutation.error, CRM_ERROR_MESSAGES)}</span>}
    </div>
  );
}
