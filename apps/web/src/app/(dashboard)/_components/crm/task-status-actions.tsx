'use client';

import type { UpdateTaskInput } from '@alacak-takip/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { CRM_ERROR_MESSAGES } from '@/lib/crm-labels';
import { describeApiError } from '@/lib/errors';
import { useIdempotencyKey } from '@/lib/idempotency';
import { updateTask } from '@/lib/task-api';
import type { Task } from '@/lib/task-types';

// Row actions for one task: OPEN → start / done / cancel, IN_PROGRESS →
// done / cancel. One Idempotency-Key per row, renewed after each success
// (the next status change is a different request).
export function TaskStatusActions({ task }: { task: Task }) {
  const queryClient = useQueryClient();
  const { key, renew } = useIdempotencyKey();
  const [confirmCancel, setConfirmCancel] = useState(false);
  const mutation = useMutation({
    mutationFn: (status: NonNullable<UpdateTaskInput['status']>) => updateTask(task.id, { status }, key),
    onSuccess: () => {
      renew();
      setConfirmCancel(false);
      void queryClient.invalidateQueries({ queryKey: ['tasks'] });
    },
  });
  if (task.status === 'DONE' || task.status === 'CANCELLED') return null;

  const btn = 'rounded-md border px-2.5 py-1 text-xs font-medium disabled:opacity-50';
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex flex-wrap justify-end gap-1.5">
        {confirmCancel ? (
          <>
            <span className="self-center text-xs text-slate-600">İptal edilsin mi?</span>
            <button type="button" disabled={mutation.isPending} onClick={() => mutation.mutate('CANCELLED')} className={`${btn} border-red-300 text-red-700 hover:bg-red-50`}>
              Evet, iptal et
            </button>
            <button type="button" disabled={mutation.isPending} onClick={() => setConfirmCancel(false)} className={`${btn} border-slate-300 text-slate-700 hover:bg-slate-50`}>
              Vazgeç
            </button>
          </>
        ) : (
          <>
            {task.status === 'OPEN' && (
              <button type="button" disabled={mutation.isPending} onClick={() => mutation.mutate('IN_PROGRESS')} className={`${btn} border-sky-300 text-sky-800 hover:bg-sky-50`}>
                Başla
              </button>
            )}
            <button type="button" disabled={mutation.isPending} onClick={() => mutation.mutate('DONE')} className={`${btn} border-emerald-300 text-emerald-800 hover:bg-emerald-50`}>
              Tamamla
            </button>
            <button type="button" disabled={mutation.isPending} onClick={() => setConfirmCancel(true)} className={`${btn} border-slate-300 text-slate-600 hover:bg-slate-50`}>
              İptal
            </button>
          </>
        )}
      </div>
      {mutation.isError && <span className="text-xs text-red-600">{describeApiError(mutation.error, CRM_ERROR_MESSAGES)}</span>}
    </div>
  );
}
