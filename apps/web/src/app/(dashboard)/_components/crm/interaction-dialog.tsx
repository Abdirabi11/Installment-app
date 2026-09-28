'use client';

import { channelSchema, interactionOutcomeSchema, type ChannelInput, type InteractionOutcomeInput } from '@alacak-takip/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { DialogShell } from '../dialog-shell';
import type { PickedCustomer } from './customer-picker';
import { useActiveFiles } from './customer-files';

import { CHANNEL_LABELS, CRM_ERROR_MESSAGES, OUTCOME_LABELS } from '@/lib/crm-labels';
import { describeApiError } from '@/lib/errors';
import { useIdempotencyKey } from '@/lib/idempotency';
import { createInteraction } from '@/lib/interaction-api';

const QUICK_CHANNELS: readonly ChannelInput[] = ['PHONE', 'SMS', 'IN_PERSON', 'WHATSAPP'];

// "YYYY-MM-DDTHH:mm" in the user's own clock, for datetime-local.
const localNowInput = (): string => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};

type InteractionDialogProps = {
  customer: PickedCustomer;
  onClose: () => void;
  // After "promise given": carry the channel/file on to the promise form.
  onPromiseGiven: (ctx: { channel: ChannelInput; fileId: string }) => void;
};

// §21/§22: log a contact — how, when, what came of it. Append-only: a wrong
// entry is corrected by logging another, never edited.
export function InteractionDialog({ customer, onClose, onPromiseGiven }: InteractionDialogProps) {
  const queryClient = useQueryClient();
  const { key, renew } = useIdempotencyKey();
  const files = useActiveFiles(customer.id);
  const [channel, setChannel] = useState<ChannelInput>('PHONE');
  const [outcome, setOutcome] = useState<InteractionOutcomeInput | ''>('');
  const [fileId, setFileId] = useState('');
  const [occurredAt, setOccurredAt] = useState(localNowInput());
  const [note, setNote] = useState('');
  const [tried, setTried] = useState(false);

  const nowInput = localNowInput();
  const errors = {
    outcome: outcome ? null : 'Görüşmenin sonucunu seçin.',
    occurredAt: !occurredAt ? 'Zamanı girin.' : occurredAt > nowInput ? 'Görüşme zamanı ileri bir tarih olamaz.' : null,
  };
  const valid = Object.values(errors).every((e) => e === null);

  const mutation = useMutation({
    mutationFn: () =>
      createInteraction(
        {
          customerId: customer.id,
          channel,
          outcome: outcome as InteractionOutcomeInput,
          occurredAt: new Date(occurredAt).toISOString(),
          ...(fileId ? { fileId } : {}),
          ...(note.trim() ? { note: note.trim() } : {}),
        },
        key,
      ),
    onSuccess: () => {
      renew();
      void queryClient.invalidateQueries({ queryKey: ['interactions'] });
      if (outcome !== 'PROMISE_GIVEN') onClose();
    },
  });

  if (mutation.isSuccess && outcome === 'PROMISE_GIVEN') {
    return (
      <DialogShell title="Görüşme kaydedildi">
        <p className="text-sm text-slate-600">Müşteri ödeme sözü verdi. Sözü şimdi kaydederseniz söz tarihinde otomatik değerlendirilir.</p>
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">
            Kapat
          </button>
          <button type="button" onClick={() => onPromiseGiven({ channel, fileId })} className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800">
            Ödeme Sözünü Kaydet
          </button>
        </div>
      </DialogShell>
    );
  }

  const err = (m: string | null) => (tried && m ? <span className="text-xs text-red-600">{m}</span> : null);
  return (
    <DialogShell title="Görüşme Kaydet" subtitle={customer.fullName}>
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          setTried(true);
          if (valid) mutation.mutate();
        }}
        className="flex flex-col gap-3 text-sm"
      >
        <fieldset>
          <legend className="font-medium text-slate-700">Kanal</legend>
          <div className="mt-1 flex flex-wrap gap-2">
            {channelSchema.options.map((c) => (
              <label
                key={c}
                className={`cursor-pointer rounded-md border px-3 py-1.5 ${channel === c ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-300 text-slate-700 hover:bg-slate-50'} ${
                  QUICK_CHANNELS.includes(c) ? '' : 'text-xs'
                }`}
              >
                <input type="radio" name="channel" value={c} checked={channel === c} onChange={() => setChannel(c)} className="sr-only" />
                {CHANNEL_LABELS[c]}
              </label>
            ))}
          </div>
        </fieldset>
        <label className="flex flex-col gap-1">
          <span className="font-medium text-slate-700">Sonuç</span>
          <select value={outcome} onChange={(e) => setOutcome(e.target.value as InteractionOutcomeInput | '')} className="rounded-md border border-slate-300 px-3 py-2">
            <option value="">Seçin…</option>
            {interactionOutcomeSchema.options.map((o) => (
              <option key={o} value={o}>
                {OUTCOME_LABELS[o]}
              </option>
            ))}
          </select>
          {err(errors.outcome)}
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1">
            <span className="font-medium text-slate-700">Dosya <span className="font-normal text-slate-400">(isteğe bağlı)</span></span>
            <select value={fileId} onChange={(e) => setFileId(e.target.value)} className="rounded-md border border-slate-300 px-3 py-2">
              <option value="">Müşteri geneli</option>
              {(files.data?.items ?? []).map((f) => (
                <option key={f.id} value={f.id}>
                  {f.fileNo}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="font-medium text-slate-700">Zaman</span>
            <input type="datetime-local" max={nowInput} value={occurredAt} onChange={(e) => setOccurredAt(e.target.value)} className="rounded-md border border-slate-300 px-3 py-2" />
            {err(errors.occurredAt)}
          </label>
        </div>
        <label className="flex flex-col gap-1">
          <span className="font-medium text-slate-700">Not <span className="font-normal text-slate-400">(isteğe bağlı)</span></span>
          <textarea rows={3} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} className="rounded-md border border-slate-300 px-3 py-2" />
        </label>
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
            {mutation.isPending ? 'Kaydediliyor…' : 'Görüşmeyi Kaydet'}
          </button>
        </div>
      </form>
    </DialogShell>
  );
}
