'use client';

import { channelSchema, type ChannelInput } from '@alacak-takip/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { DialogShell } from '../dialog-shell';
import { CustomerPicker, type PickedCustomer } from './customer-picker';
import { useActiveFiles } from './customer-files';

import { CHANNEL_LABELS, CRM_ERROR_MESSAGES } from '@/lib/crm-labels';
import { describeApiError } from '@/lib/errors';
import { useIdempotencyKey } from '@/lib/idempotency';
import { dateInputToLocalDate, localTodayInput } from '@/lib/local-date';
import { parseMajorAmountToMinorUnits } from '@/lib/money-input';
import { createPromise } from '@/lib/promise-api';

type PromiseDialogProps = {
  customer?: PickedCustomer; // fixed (customer screen); otherwise picked here
  initialChannel?: ChannelInput;
  initialFileId?: string;
  onClose: () => void;
};

// §23 — a customer's promise to pay an amount by a date. Its outcome (KEPT /
// PARTIALLY_KEPT / BROKEN) is not chosen here or anywhere by hand: the
// evaluator computes it from the money actually collected between the
// interview and the promised date, on and after that date.
export function PromiseDialog({ customer: fixed, initialChannel = 'PHONE', initialFileId = '', onClose }: PromiseDialogProps) {
  const queryClient = useQueryClient();
  const { key, renew } = useIdempotencyKey();
  const [picked, setPicked] = useState<PickedCustomer | null>(fixed ?? null);
  const customer = fixed ?? picked;
  const files = useActiveFiles(customer?.id);
  const [fileId, setFileId] = useState(initialFileId);
  const [interviewAt, setInterviewAt] = useState(localTodayInput());
  const [promisedAt, setPromisedAt] = useState('');
  const [amount, setAmount] = useState('');
  const [channel, setChannel] = useState<ChannelInput>(initialChannel);
  const [note, setNote] = useState('');
  const [tried, setTried] = useState(false);

  const file = files.data?.items.find((f) => f.id === fileId);
  const currency = file?.currency ?? 'TRY';
  const minor = parseMajorAmountToMinorUnits(amount);
  const today = localTodayInput();
  const errors = {
    customer: customer ? null : 'Müşteri seçin.',
    amount: minor === null || minor <= 0n ? 'Geçerli bir tutar girin (ör. 1250.50 veya 1250,50).' : null,
    interviewAt: !interviewAt ? 'Görüşme tarihini girin.' : interviewAt > today ? 'Görüşme tarihi ileri bir tarih olamaz.' : null,
    promisedAt: !promisedAt ? 'Söz tarihini girin.' : promisedAt < interviewAt ? 'Söz tarihi görüşme tarihinden önce olamaz.' : promisedAt < today ? 'Söz tarihi geçmişte olamaz.' : null,
  };
  const valid = Object.values(errors).every((e) => e === null);

  const mutation = useMutation({
    mutationFn: () =>
      createPromise(
        {
          customerId: customer?.id ?? '',
          ...(fileId ? { fileId } : {}),
          interviewAt: dateInputToLocalDate(interviewAt),
          promisedAt: dateInputToLocalDate(promisedAt),
          amount: (minor ?? 0n).toString(),
          currency,
          channel,
          ...(note.trim() ? { note: note.trim() } : {}),
        },
        key,
      ),
    onSuccess: () => {
      renew();
      void queryClient.invalidateQueries({ queryKey: ['promises'] });
      onClose();
    },
  });

  const err = (m: string | null) => (tried && m ? <span className="text-xs text-red-600">{m}</span> : null);
  return (
    <DialogShell title="Ödeme Sözü Kaydet" subtitle="Sözün tutulup tutulmadığı, söz tarihinde tahsilatlara bakılarak otomatik değerlendirilir.">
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
            <span className="font-medium text-slate-700">Dosya <span className="font-normal text-slate-400">(isteğe bağlı)</span></span>
            <select value={fileId} onChange={(e) => setFileId(e.target.value)} className="rounded-md border border-slate-300 px-3 py-2">
              <option value="">Müşteri geneli</option>
              {(files.data?.items ?? []).map((f) => (
                <option key={f.id} value={f.id}>
                  {f.fileNo} — {f.description ?? 'açıklama yok'}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1">
            <span className="font-medium text-slate-700">Görüşme tarihi</span>
            <input type="date" max={today} value={interviewAt} onChange={(e) => setInterviewAt(e.target.value)} className="rounded-md border border-slate-300 px-3 py-2" />
            {err(errors.interviewAt)}
          </label>
          <label className="flex flex-col gap-1">
            <span className="font-medium text-slate-700">Söz tarihi</span>
            <input type="date" min={today} value={promisedAt} onChange={(e) => setPromisedAt(e.target.value)} className="rounded-md border border-slate-300 px-3 py-2" />
            {err(errors.promisedAt)}
          </label>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1">
            <span className="font-medium text-slate-700">Tutar ({currency})</span>
            <input inputMode="decimal" placeholder="0.00" value={amount} onChange={(e) => setAmount(e.target.value)} className="rounded-md border border-slate-300 px-3 py-2" />
            {err(errors.amount)}
          </label>
          <label className="flex flex-col gap-1">
            <span className="font-medium text-slate-700">Kanal</span>
            <select value={channel} onChange={(e) => setChannel(e.target.value as ChannelInput)} className="rounded-md border border-slate-300 px-3 py-2">
              {channelSchema.options.map((c) => (
                <option key={c} value={c}>
                  {CHANNEL_LABELS[c]}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className="flex flex-col gap-1">
          <span className="font-medium text-slate-700">Not <span className="font-normal text-slate-400">(isteğe bağlı)</span></span>
          <textarea rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} className="rounded-md border border-slate-300 px-3 py-2" />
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
            {mutation.isPending ? 'Kaydediliyor…' : 'Sözü Kaydet'}
          </button>
        </div>
      </form>
    </DialogShell>
  );
}
