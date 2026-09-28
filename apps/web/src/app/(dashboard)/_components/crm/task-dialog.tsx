'use client';

import { taskPrioritySchema, taskTypeSchema, type TaskPriorityInput, type TaskTypeInput } from '@alacak-takip/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { DialogShell } from '../dialog-shell';
import { CustomerPicker, type PickedCustomer } from './customer-picker';
import { useActiveFiles } from './customer-files';

import { CRM_ERROR_MESSAGES, PRIORITY_LABELS, TASK_TYPE_LABELS } from '@/lib/crm-labels';
import { describeApiError } from '@/lib/errors';
import { useIdempotencyKey } from '@/lib/idempotency';
import { dateInputToLocalDate, localTodayInput } from '@/lib/local-date';
import { createTask } from '@/lib/task-api';
import { useAuthStore } from '@/store/auth.store';

type TaskDialogProps = { customer?: PickedCustomer; onClose: () => void };

// A manual follow-up task on one of the customer's files. The owner is the
// user or the file's own agent — the server accepts only an active staff
// member who can see the file (TASK_OWNER_INVALID otherwise).
export function TaskDialog({ customer: fixed, onClose }: TaskDialogProps) {
  const queryClient = useQueryClient();
  const me = useAuthStore((s) => s.user);
  const { key, renew } = useIdempotencyKey();
  const [picked, setPicked] = useState<PickedCustomer | null>(fixed ?? null);
  const customer = fixed ?? picked;
  const files = useActiveFiles(customer?.id);
  const [fileId, setFileId] = useState('');
  const [type, setType] = useState<TaskTypeInput>('OVERDUE_CALL');
  const [dueDate, setDueDate] = useState(localTodayInput());
  const [priority, setPriority] = useState<TaskPriorityInput>('NORMAL');
  const [ownerChoice, setOwnerChoice] = useState<'me' | 'fileAgent'>('me');
  const [tried, setTried] = useState(false);

  const file = files.data?.items.find((f) => f.id === fileId);
  const fileAgentId = file?.assignedUserId && file.assignedUserId !== me?.id ? file.assignedUserId : null;
  const ownerId = ownerChoice === 'fileAgent' && fileAgentId ? fileAgentId : (me?.id ?? '');
  const today = localTodayInput();
  const errors = {
    customer: customer ? null : 'Müşteri seçin.',
    file: fileId ? null : 'Görevin ait olduğu dosyayı seçin.',
    dueDate: !dueDate ? 'Tarih girin.' : dueDate < today ? 'Görev tarihi geçmişte olamaz.' : null,
  };
  const valid = Object.values(errors).every((e) => e === null);

  const mutation = useMutation({
    mutationFn: () =>
      createTask({ customerId: customer?.id ?? '', fileId, type, dueDate: dateInputToLocalDate(dueDate), ownerId, priority }, key),
    onSuccess: () => {
      renew();
      void queryClient.invalidateQueries({ queryKey: ['tasks'] });
      onClose();
    },
  });

  const err = (m: string | null) => (tried && m ? <span className="text-xs text-red-600">{m}</span> : null);
  return (
    <DialogShell title="Görev Oluştur">
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          setTried(true);
          if (valid) mutation.mutate();
        }}
        className="flex flex-col gap-3 text-sm"
      >
        {!fixed && (
          <label className="flex flex-col gap-1">
            <span className="font-medium text-slate-700">Müşteri</span>
            <CustomerPicker value={picked} onChange={(c) => { setPicked(c); setFileId(''); }} />
            {err(errors.customer)}
          </label>
        )}
        {customer && (
          <label className="flex flex-col gap-1">
            <span className="font-medium text-slate-700">Dosya</span>
            <select value={fileId} onChange={(e) => { setFileId(e.target.value); setOwnerChoice('me'); }} className="rounded-md border border-slate-300 px-3 py-2">
              <option value="">Seçin…</option>
              {(files.data?.items ?? []).map((f) => (
                <option key={f.id} value={f.id}>
                  {f.fileNo} — {f.description ?? 'açıklama yok'}
                </option>
              ))}
            </select>
            {files.isSuccess && files.data.items.length === 0 && <span className="text-xs text-slate-500">Müşterinin aktif dosyası yok.</span>}
            {err(errors.file)}
          </label>
        )}
        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1">
            <span className="font-medium text-slate-700">Tür</span>
            <select value={type} onChange={(e) => setType(e.target.value as TaskTypeInput)} className="rounded-md border border-slate-300 px-3 py-2">
              {taskTypeSchema.options.map((t) => (
                <option key={t} value={t}>
                  {TASK_TYPE_LABELS[t]}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="font-medium text-slate-700">Öncelik</span>
            <select value={priority} onChange={(e) => setPriority(e.target.value as TaskPriorityInput)} className="rounded-md border border-slate-300 px-3 py-2">
              {taskPrioritySchema.options.map((p) => (
                <option key={p} value={p}>
                  {PRIORITY_LABELS[p]}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className="flex flex-col gap-1">
          <span className="font-medium text-slate-700">Tarih</span>
          <input type="date" min={today} value={dueDate} onChange={(e) => setDueDate(e.target.value)} className="w-48 rounded-md border border-slate-300 px-3 py-2" />
          {err(errors.dueDate)}
        </label>
        {fileAgentId && (
          <fieldset className="flex flex-col gap-1">
            <legend className="font-medium text-slate-700">Sorumlu</legend>
            <label className="flex items-center gap-2">
              <input type="radio" name="owner" checked={ownerChoice === 'me'} onChange={() => setOwnerChoice('me')} /> Ben
            </label>
            <label className="flex items-center gap-2">
              <input type="radio" name="owner" checked={ownerChoice === 'fileAgent'} onChange={() => setOwnerChoice('fileAgent')} /> Dosyanın sorumlu personeli
            </label>
          </fieldset>
        )}
        {mutation.isError && (
          <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-red-700">
            {describeApiError(mutation.error, CRM_ERROR_MESSAGES)}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} disabled={mutation.isPending} className="rounded-md border border-slate-300 px-4 py-2 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60">
            Vazgeç
          </button>
          <button type="submit" disabled={mutation.isPending} className="rounded-md bg-slate-900 px-4 py-2 font-medium text-white hover:bg-slate-800 disabled:opacity-60">
            {mutation.isPending ? 'Kaydediliyor…' : 'Görevi Oluştur'}
          </button>
        </div>
      </form>
    </DialogShell>
  );
}
