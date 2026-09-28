'use client';

import { channelSchema, interactionOutcomeSchema, type ChannelInput } from '@alacak-takip/shared';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { z } from 'zod';

import { DialogShell } from '../dialog-shell';
import type { PickedCustomer } from './customer-picker';
import { useActiveFiles } from './customer-files';
import { applyServerError } from './form-errors';
import { CHANNEL_ICON } from './icons';
import { ChoiceChip, Field, GhostButton, PrimaryButton, inputCls } from './ui';

import { CHANNEL_LABELS, OUTCOME_GROUPS, OUTCOME_LABELS, OUTCOME_TONE } from '@/lib/crm-labels';
import { useIdempotencyKey } from '@/lib/idempotency';
import { createInteraction } from '@/lib/interaction-api';

// "YYYY-MM-DDTHH:mm" in the user's own clock, for datetime-local.
const localNowInput = (): string => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};

const schema = z.object({
  channel: channelSchema,
  outcome: z.union([interactionOutcomeSchema, z.literal('')]).refine((v) => v !== '', 'Görüşmenin sonucunu seçin.'),
  fileId: z.string(),
  occurredAt: z
    .string()
    .min(1, 'Zamanı girin.')
    .refine((v) => v <= localNowInput(), 'Görüşme zamanı ileri bir tarih olamaz.'),
  note: z.string().max(2000, 'En fazla 2000 karakter.'),
});
type Values = z.input<typeof schema>;
type Parsed = z.output<typeof schema>;

type InteractionDialogProps = {
  customer: PickedCustomer;
  onClose: () => void; // cancelled — nothing saved
  onSaved: () => void; // saved (any outcome but "promise given")
  // Called instead of onClose when the outcome was "promise given": the
  // parent opens the promise form at once, carrying channel and file over.
  onPromiseGiven: (ctx: { channel: ChannelInput; fileId: string }) => void;
};

// §21/§22: log a contact — how, when, what came of it. Append-only: a wrong
// entry is corrected by logging another, never edited.
export function InteractionDialog({ customer, onClose, onSaved, onPromiseGiven }: InteractionDialogProps) {
  const queryClient = useQueryClient();
  const { key, renew } = useIdempotencyKey();
  const files = useActiveFiles(customer.id);
  const [formError, setFormError] = useState<string | null>(null);

  const {
    register,
    control,
    handleSubmit,
    setError,
    formState: { errors },
  } = useForm<Values, unknown, Parsed>({
    resolver: zodResolver(schema),
    defaultValues: { channel: 'PHONE', outcome: '', fileId: '', occurredAt: localNowInput(), note: '' },
  });

  const mutation = useMutation({
    mutationFn: (v: Parsed) =>
      createInteraction(
        {
          customerId: customer.id,
          channel: v.channel,
          outcome: v.outcome as Exclude<Parsed['outcome'], ''>,
          occurredAt: new Date(v.occurredAt).toISOString(),
          ...(v.fileId ? { fileId: v.fileId } : {}),
          ...(v.note.trim() ? { note: v.note.trim() } : {}),
        },
        key,
      ),
    onSuccess: (_created, v) => {
      renew();
      void queryClient.invalidateQueries({ queryKey: ['interactions'] });
      if (v.outcome === 'PROMISE_GIVEN') onPromiseGiven({ channel: v.channel, fileId: v.fileId });
      else onSaved();
    },
    onError: (error) => setFormError(applyServerError(error, setError, ['channel', 'outcome', 'fileId', 'occurredAt', 'note'])),
  });

  return (
    <DialogShell title="Görüşme Kaydet" subtitle={`${customer.fullName} · ${customer.customerNo}`} wide>
      <form
        noValidate
        onSubmit={handleSubmit((v) => {
          setFormError(null);
          mutation.mutate(v);
        })}
        className="flex flex-col gap-5"
      >
        <Controller
          control={control}
          name="channel"
          render={({ field }) => (
            <Field label="Kanal">
              <div className="flex flex-wrap gap-2">
                {channelSchema.options.map((c) => {
                  const Icon = CHANNEL_ICON[c];
                  return (
                    <ChoiceChip key={c} selected={field.value === c} onClick={() => field.onChange(c)}>
                      <Icon className="h-4 w-4" /> {CHANNEL_LABELS[c]}
                    </ChoiceChip>
                  );
                })}
              </div>
            </Field>
          )}
        />

        <Controller
          control={control}
          name="outcome"
          render={({ field }) => (
            <Field label="Sonuç" error={errors.outcome?.message}>
              <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-slate-50/60 p-3">
                {OUTCOME_GROUPS.map((g) => (
                  <div key={g.label}>
                    <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">{g.label}</p>
                    <div className="flex flex-wrap gap-2">
                      {g.outcomes.map((o) => (
                        <ChoiceChip key={o} selected={field.value === o} tone={OUTCOME_TONE[o]} onClick={() => field.onChange(o)}>
                          {OUTCOME_LABELS[o]}
                        </ChoiceChip>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </Field>
          )}
        />

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Dosya" hint="(isteğe bağlı)" error={errors.fileId?.message}>
            <select className={inputCls()} {...register('fileId')}>
              <option value="">Müşteri geneli</option>
              {(files.data?.items ?? []).map((f) => (
                <option key={f.id} value={f.id}>
                  {f.fileNo} — {f.description ?? 'açıklama yok'}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Zaman" error={errors.occurredAt?.message}>
            <input type="datetime-local" max={localNowInput()} className={inputCls(!!errors.occurredAt)} {...register('occurredAt')} />
          </Field>
        </div>

        <Field label="Not" hint="(isteğe bağlı)" error={errors.note?.message}>
          <textarea rows={3} maxLength={2000} placeholder="Ne konuşuldu? Bir sonraki adım ne?" className={inputCls(!!errors.note)} {...register('note')} />
        </Field>

        {formError && (
          <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
            {formError}
          </p>
        )}

        <div className="flex items-center justify-between gap-3 border-t border-slate-100 pt-4">
          <p className="text-xs text-slate-500">&ldquo;Ödeme sözü verdi&rdquo; seçerseniz kayıttan sonra söz formu açılır.</p>
          <div className="flex gap-2">
            <GhostButton onClick={onClose} disabled={mutation.isPending}>
              Vazgeç
            </GhostButton>
            <PrimaryButton type="submit" pending={mutation.isPending}>
              Görüşmeyi Kaydet
            </PrimaryButton>
          </div>
        </div>
      </form>
    </DialogShell>
  );
}
