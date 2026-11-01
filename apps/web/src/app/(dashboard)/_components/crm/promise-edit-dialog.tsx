'use client';

import { channelSchema, PROMISE_EDIT_REASON_MIN, type ChannelInput } from '@alacak-takip/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { DialogShell } from '../dialog-shell';
import { StaffSelect } from '../filters/lookup-selects';
import { localDateInput } from './time';
import { Field, GhostButton, PrimaryButton, inputCls } from './ui';

import { CHANNEL_LABELS, CRM_ERROR_MESSAGES } from '@/lib/crm-labels';
import { describeApiError, getApiErrorCode } from '@/lib/errors';
import { useIdempotencyKey } from '@/lib/idempotency';
import { dateInputToLocalDate } from '@/lib/local-date';
import { minorUnitsToInputValue, parseMajorAmountToMinorUnits } from '@/lib/money-input';
import { editPromise, type EditPromiseRequest } from '@/lib/promise-api';
import type { PaymentPromise } from '@/lib/promise-types';

// Ödeme Sözü düzenleme (§23). The §23 labels, pre-filled; Müşteri read-only;
// no status field (Yerine Getirildi / Kısmen / Tutulmadı are set by the
// system on the Söz Tarihi). A required "Düzenleme nedeni" goes to the audit
// row (§36 Açıklama). Only the fields that changed are sent.
export function PromiseEditDialog({ promise, onClose }: { promise: PaymentPromise; onClose: () => void }) {
  const queryClient = useQueryClient();
  const { key } = useIdempotencyKey();
  const initial = {
    promisedAt: promise.promisedAt.slice(0, 10),
    amount: minorUnitsToInputValue(BigInt(promise.amount)),
    interviewAt: promise.interviewAt.slice(0, 10),
    channel: promise.channel,
    ownerId: promise.ownerId,
    note: promise.note ?? '',
  };
  const [v, setV] = useState(initial);
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const set = <K extends keyof typeof initial>(k: K, value: (typeof initial)[K]) => setV((s) => ({ ...s, [k]: value }));

  const today = localDateInput();
  const amount = parseMajorAmountToMinorUnits(v.amount);
  const errors = {
    promisedAt: v.promisedAt < today ? 'Söz Tarihi bugünden önce olamaz.' : undefined,
    interviewAt: v.interviewAt > today ? 'Görüşme Tarihi bugünden sonra olamaz.' : v.interviewAt > initial.interviewAt ? 'Görüşme Tarihi ileri alınamaz.' : undefined,
    amount: amount === null || amount <= 0n ? 'Geçerli bir tutar girin (ör. 1.250,50).' : undefined,
    reason: reason.trim().length < PROMISE_EDIT_REASON_MIN ? `Düzenleme nedeni en az ${PROMISE_EDIT_REASON_MIN} karakter olmalıdır.` : undefined,
  };

  const body = (): EditPromiseRequest => ({
    updatedAt: promise.updatedAt,
    editReason: reason.trim(),
    ...(v.promisedAt !== initial.promisedAt ? { promisedAt: dateInputToLocalDate(v.promisedAt) } : {}),
    ...(amount !== null && v.amount !== initial.amount && amount !== BigInt(promise.amount) ? { amount: amount.toString() } : {}),
    ...(v.interviewAt !== initial.interviewAt ? { interviewAt: dateInputToLocalDate(v.interviewAt) } : {}),
    ...(v.channel !== initial.channel ? { channel: v.channel } : {}),
    ...(v.ownerId !== initial.ownerId && v.ownerId !== '' ? { ownerId: v.ownerId } : {}),
    ...(v.note !== initial.note ? { note: v.note.trim() === '' ? null : v.note.trim() } : {}),
  });
  const changed = Object.keys(body()).length > 2;

  const mutation = useMutation({
    mutationFn: () => editPromise(promise.id, body(), key),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['promises'] });
      void queryClient.invalidateQueries({ queryKey: ['promise-history', promise.id] });
      onClose();
    },
    onError: (error) => {
      if (getApiErrorCode(error) === 'PROMISE_CHANGED' || getApiErrorCode(error) === 'PROMISE_NOT_EDITABLE') void queryClient.invalidateQueries({ queryKey: ['promises'] });
    },
  });
  const show = (e: string | undefined) => (touched ? e : undefined);

  return (
    <DialogShell title="Ödeme Sözünü Düzenle" subtitle="Durum sistem tarafından söz tarihinde belirlenir; burada değiştirilemez.">
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          setTouched(true);
          if (Object.values(errors).some(Boolean) || !changed) return;
          mutation.mutate();
        }}
      >
        <Field label="Müşteri">
          <input value={promise.customerName} readOnly disabled className={`${inputCls()} bg-slate-50 text-slate-600`} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Söz Tarihi" error={show(errors.promisedAt)}>
            <input type="date" min={today} value={v.promisedAt} onChange={(e) => set('promisedAt', e.target.value)} className={inputCls(!!show(errors.promisedAt))} />
          </Field>
          <Field label="Söz Verilen Tutar" hint="(₺)" error={show(errors.amount)}>
            <input inputMode="decimal" value={v.amount} onChange={(e) => set('amount', e.target.value)} className={inputCls(!!show(errors.amount))} />
          </Field>
          <Field label="Görüşme Tarihi" error={show(errors.interviewAt)}>
            <input type="date" max={today} value={v.interviewAt} onChange={(e) => set('interviewAt', e.target.value)} className={inputCls(!!show(errors.interviewAt))} />
          </Field>
          <Field label="Görüşme Kanalı">
            <select value={v.channel} onChange={(e) => set('channel', e.target.value as ChannelInput)} className={inputCls()}>
              {channelSchema.options.map((c) => (
                <option key={c} value={c}>
                  {CHANNEL_LABELS[c]}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <Field label="Sorumlu Personel">
          <StaffSelect value={v.ownerId} onChange={(id) => set('ownerId', id)} branchId={promise.branchId} />
        </Field>
        <Field label="Açıklama">
          <textarea rows={2} maxLength={1000} value={v.note} onChange={(e) => set('note', e.target.value)} className={inputCls()} />
        </Field>
        <Field label="Düzenleme nedeni" hint="(zorunlu — denetim kaydına yazılır)" error={show(errors.reason)}>
          <textarea rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} className={inputCls(!!show(errors.reason))} />
        </Field>
        {touched && !changed && <p className="text-sm text-amber-700">Hiçbir alan değişmedi.</p>}
        {mutation.isError && (
          <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
            {describeApiError(mutation.error, CRM_ERROR_MESSAGES)}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <GhostButton onClick={onClose}>Vazgeç</GhostButton>
          <PrimaryButton type="submit" pending={mutation.isPending}>
            Kaydet
          </PrimaryButton>
        </div>
      </form>
    </DialogShell>
  );
}
