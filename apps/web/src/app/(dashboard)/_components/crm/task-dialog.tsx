'use client';

import { taskPrioritySchema, taskTypeSchema, type InteractionDraftWarning, type TaskPriorityInput, type TaskTypeInput } from '@alacak-takip/shared';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { z } from 'zod';

import { DialogShell } from '../dialog-shell';
import { AI_HINT, AiWarnings, TASK_WARNINGS, pickWarnings } from './ai-draft';
import { CustomerPicker, type PickedCustomer } from './customer-picker';
import { useActiveFiles } from './customer-files';
import { applyServerError } from './form-errors';
import { TASK_TYPE_ICON } from './icons';
import { localDateInput } from './time';
import { ChoiceChip, Field, GhostButton, PrimaryButton, inputCls } from './ui';

import { PRIORITY_LABELS, PRIORITY_TONE, TASK_TYPE_LABELS } from '@/lib/crm-labels';
import { useIdempotencyKey } from '@/lib/idempotency';
import { dateInputToLocalDate } from '@/lib/local-date';
import { createTask } from '@/lib/task-api';
import { useAuthStore } from '@/store/auth.store';

const schema = z.object({
  fileId: z.string().min(1, 'Görevin ait olduğu dosyayı seçin.'),
  type: taskTypeSchema,
  dueDate: z
    .string()
    .min(1, 'Tarih girin.')
    .refine((v) => v >= localDateInput(), 'Görev tarihi geçmişte olamaz.'),
  priority: taskPrioritySchema,
  owner: z.enum(['me', 'fileAgent']),
});
type Values = z.input<typeof schema>;
type Parsed = z.output<typeof schema>;

const QUICK_DUE = [
  { label: 'Bugün', offset: 0 },
  { label: 'Yarın', offset: 1 },
  { label: '3 gün', offset: 3 },
  { label: '1 hafta', offset: 7 },
] as const;

type TaskDialogProps = {
  customer?: PickedCustomer;
  onClose: () => void; // cancelled — or saved, when onSaved is not given
  onSaved?: () => void;
  // A follow-up proposed by the Görüşme Asistanı; labelled as such.
  initialFileId?: string;
  suggestion?: { type: TaskTypeInput; dueDate: string; priority: TaskPriorityInput };
  aiWarnings?: readonly InteractionDraftWarning[];
};

// A manual follow-up on one of the customer's files. Owner: the user, or the
// file's own agent — the server accepts only an active staff member who can
// see the file (TASK_OWNER_INVALID).
export function TaskDialog({ customer: fixed, onClose, onSaved, initialFileId = '', suggestion, aiWarnings }: TaskDialogProps) {
  const queryClient = useQueryClient();
  const me = useAuthStore((s) => s.user);
  const { key, renew } = useIdempotencyKey();
  const [picked, setPicked] = useState<PickedCustomer | null>(fixed ?? null);
  const [pickError, setPickError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const customer = fixed ?? picked;
  const files = useActiveFiles(customer?.id);

  const {
    register,
    control,
    handleSubmit,
    setValue,
    setError,
    watch,
    formState: { errors },
  } = useForm<Values, unknown, Parsed>({
    resolver: zodResolver(schema),
    defaultValues: {
      fileId: initialFileId,
      type: suggestion?.type ?? 'OVERDUE_CALL',
      dueDate: suggestion?.dueDate || localDateInput(),
      priority: suggestion?.priority ?? 'NORMAL',
      owner: 'me',
    },
  });
  const fileId = watch('fileId');
  const dueDate = watch('dueDate');
  const type = watch('type');
  const priority = watch('priority');
  const aiHint = (proposed: string | undefined, current: string) => (proposed && proposed === current ? { hint: AI_HINT } : {});
  const file = files.data?.items.find((f) => f.id === fileId);
  const fileAgentId = file?.assignedUserId && file.assignedUserId !== me?.id ? file.assignedUserId : null;

  const mutation = useMutation({
    mutationFn: (v: Parsed) =>
      createTask(
        {
          customerId: customer?.id ?? '',
          fileId: v.fileId,
          type: v.type,
          dueDate: dateInputToLocalDate(v.dueDate),
          ownerId: v.owner === 'fileAgent' && fileAgentId ? fileAgentId : (me?.id ?? ''),
          priority: v.priority,
        },
        key,
      ),
    onSuccess: () => {
      renew();
      void queryClient.invalidateQueries({ queryKey: ['tasks'] });
      (onSaved ?? onClose)();
    },
    onError: (error) => setFormError(applyServerError(error, setError, ['fileId', 'type', 'dueDate', 'priority'])),
  });

  return (
    <DialogShell title="Görev Oluştur" subtitle={customer ? `${customer.fullName} · ${customer.customerNo}` : undefined} wide>
      <form
        noValidate
        onSubmit={handleSubmit((v) => {
          setFormError(null);
          if (!customer) {
            setPickError('Müşteri seçin.');
            return;
          }
          mutation.mutate(v);
        })}
        className="flex flex-col gap-5"
      >
        {!fixed && (
          <Field label="Müşteri" error={pickError ?? undefined}>
            <CustomerPicker
              value={picked}
              onChange={(c) => {
                setPicked(c);
                setPickError(null);
                setValue('fileId', '');
              }}
            />
          </Field>
        )}

        <Field label="Dosya" error={errors.fileId?.message}>
          <select className={inputCls(!!errors.fileId)} disabled={!customer} {...register('fileId', { onChange: () => setValue('owner', 'me') })}>
            <option value="">{customer ? 'Seçin…' : 'Önce müşteri seçin'}</option>
            {(files.data?.items ?? []).map((f) => (
              <option key={f.id} value={f.id}>
                {f.fileNo} — {f.description ?? 'açıklama yok'}
              </option>
            ))}
          </select>
          {files.isSuccess && files.data.items.length === 0 && <span className="text-xs text-slate-500">Müşterinin aktif dosyası yok.</span>}
        </Field>

        <Controller
          control={control}
          name="type"
          render={({ field }) => (
            <Field label="Ne yapılacak?" {...aiHint(suggestion?.type, type)}>
              <div className="flex flex-wrap gap-2">
                {taskTypeSchema.options.map((t) => {
                  const Icon = TASK_TYPE_ICON[t];
                  return (
                    <ChoiceChip key={t} selected={field.value === t} onClick={() => field.onChange(t)}>
                      <Icon className="h-4 w-4" /> {TASK_TYPE_LABELS[t]}
                    </ChoiceChip>
                  );
                })}
              </div>
            </Field>
          )}
        />

        <Field label="Ne zaman?" error={errors.dueDate?.message} {...aiHint(suggestion?.dueDate, dueDate)}>
          <div className="flex flex-wrap items-center gap-2">
            {QUICK_DUE.map((q) => {
              const v = localDateInput(q.offset);
              return (
                <ChoiceChip key={q.label} selected={dueDate === v} onClick={() => setValue('dueDate', v, { shouldValidate: true })}>
                  {q.label}
                </ChoiceChip>
              );
            })}
            <input type="date" min={localDateInput()} aria-label="Görev tarihi" className={`${inputCls(!!errors.dueDate)} !w-44`} {...register('dueDate')} />
          </div>
          <AiWarnings warnings={pickWarnings(aiWarnings, TASK_WARNINGS)} />
        </Field>

        <Controller
          control={control}
          name="priority"
          render={({ field }) => (
            <Field label="Öncelik" {...aiHint(suggestion?.priority, priority)}>
              <div className="flex flex-wrap gap-2">
                {taskPrioritySchema.options.map((p) => (
                  <ChoiceChip key={p} selected={field.value === p} tone={PRIORITY_TONE[p]} onClick={() => field.onChange(p)}>
                    {PRIORITY_LABELS[p]}
                  </ChoiceChip>
                ))}
              </div>
            </Field>
          )}
        />

        {fileAgentId && (
          <Controller
            control={control}
            name="owner"
            render={({ field }) => (
              <Field label="Sorumlu">
                <div className="flex flex-wrap gap-2">
                  <ChoiceChip selected={field.value === 'me'} onClick={() => field.onChange('me')}>
                    Ben
                  </ChoiceChip>
                  <ChoiceChip selected={field.value === 'fileAgent'} onClick={() => field.onChange('fileAgent')}>
                    Dosyanın sorumlu personeli
                  </ChoiceChip>
                </div>
              </Field>
            )}
          />
        )}

        {formError && (
          <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
            {formError}
          </p>
        )}

        <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
          <GhostButton onClick={onClose} disabled={mutation.isPending}>
            Vazgeç
          </GhostButton>
          <PrimaryButton type="submit" pending={mutation.isPending}>
            Görevi Oluştur
          </PrimaryButton>
        </div>
      </form>
    </DialogShell>
  );
}
