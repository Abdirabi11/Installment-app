'use client';

import { channelSchema, type ChannelInput, type InteractionDraftWarning } from '@alacak-takip/shared';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { z } from 'zod';

import { DialogShell } from '../dialog-shell';
import { AI_HINT, AiWarnings, PROMISE_AMOUNT_WARNINGS, PROMISE_DATE_WARNINGS, pickWarnings } from './ai-draft';
import { CustomerPicker, type PickedCustomer } from './customer-picker';
import { useActiveFiles } from './customer-files';
import { applyServerError } from './form-errors';
import { CHANNEL_ICON } from './icons';
import { endOfMonthInput, localDateInput } from './time';
import { ChoiceChip, Field, GhostButton, InfoAlert, PrimaryButton, inputCls } from './ui';

import { CHANNEL_LABELS, PROMISE_AUTO_STATUS_TEXT, PROMISE_AUTO_STATUS_TITLE } from '@/lib/crm-labels';
import { useIdempotencyKey } from '@/lib/idempotency';
import { dateInputToLocalDate } from '@/lib/local-date';
import { parseMajorAmountToMinorUnits } from '@/lib/money-input';
import { createPromise } from '@/lib/promise-api';

const schema = z
  .object({
    fileId: z.string(),
    interviewAt: z.string().min(1, 'Görüşme tarihini girin.'),
    promisedAt: z.string().min(1, 'Söz tarihini girin.'),
    amount: z
      .string()
      .refine((v) => (parseMajorAmountToMinorUnits(v) ?? 0n) > 0n, 'Geçerli bir tutar girin (ör. 1.250,50).'),
    channel: channelSchema,
    note: z.string().max(1000, 'En fazla 1000 karakter.'),
  })
  .superRefine((v, ctx) => {
    const today = localDateInput();
    if (v.interviewAt > today) ctx.addIssue({ code: 'custom', path: ['interviewAt'], message: 'Görüşme tarihi ileri bir tarih olamaz.' });
    if (v.promisedAt && v.promisedAt < v.interviewAt) {
      ctx.addIssue({ code: 'custom', path: ['promisedAt'], message: 'Söz tarihi görüşme tarihinden önce olamaz.' });
    } else if (v.promisedAt && v.promisedAt < today) {
      ctx.addIssue({ code: 'custom', path: ['promisedAt'], message: 'Söz tarihi geçmişte olamaz.' });
    }
  });
type Values = z.input<typeof schema>;
type Parsed = z.output<typeof schema>;

type PromiseDialogProps = {
  customer?: PickedCustomer; // fixed (customer card); otherwise picked here
  initialChannel?: ChannelInput;
  initialFileId?: string;
  // From the Görüşme Asistanı, already in input format ("2500,50",
  // "YYYY-MM-DD"); empty when the AI found none. Labelled as AI proposals.
  initialAmount?: string;
  initialPromisedAt?: string;
  aiWarnings?: readonly InteractionDraftWarning[];
  onClose: () => void; // cancelled — nothing saved
  onSaved?: () => void; // defaults to onClose
};

const QUICK_DATES = [
  { label: 'Yarın', value: () => localDateInput(1) },
  { label: '3 gün', value: () => localDateInput(3) },
  { label: '1 hafta', value: () => localDateInput(7) },
  { label: 'Ay sonu', value: () => endOfMonthInput() },
] as const;

// §23 — a customer's promise to pay an amount by a date. Its outcome is
// never chosen here: see PROMISE_AUTO_STATUS_TEXT.
export function PromiseDialog({
  customer: fixed,
  initialChannel = 'PHONE',
  initialFileId = '',
  initialAmount = '',
  initialPromisedAt = '',
  aiWarnings,
  onClose,
  onSaved,
}: PromiseDialogProps) {
  const queryClient = useQueryClient();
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
    defaultValues: { fileId: initialFileId, interviewAt: localDateInput(), promisedAt: initialPromisedAt, amount: initialAmount, channel: initialChannel, note: '' },
  });
  const fileId = watch('fileId');
  const promisedAt = watch('promisedAt');
  const amount = watch('amount');
  const amountWarnings = pickWarnings(aiWarnings, PROMISE_AMOUNT_WARNINGS);
  const dateWarnings = pickWarnings(aiWarnings, PROMISE_DATE_WARNINGS);
  const currency = files.data?.items.find((f) => f.id === fileId)?.currency ?? 'TRY';

  const mutation = useMutation({
    mutationFn: (v: Parsed) =>
      createPromise(
        {
          customerId: customer?.id ?? '',
          ...(v.fileId ? { fileId: v.fileId } : {}),
          interviewAt: dateInputToLocalDate(v.interviewAt),
          promisedAt: dateInputToLocalDate(v.promisedAt),
          amount: (parseMajorAmountToMinorUnits(v.amount) ?? 0n).toString(),
          currency,
          channel: v.channel,
          ...(v.note.trim() ? { note: v.note.trim() } : {}),
        },
        key,
      ),
    onSuccess: () => {
      renew();
      void queryClient.invalidateQueries({ queryKey: ['promises'] });
      (onSaved ?? onClose)();
    },
    onError: (error) => setFormError(applyServerError(error, setError, ['fileId', 'interviewAt', 'promisedAt', 'amount', 'channel', 'note'])),
  });

  return (
    <DialogShell title="Ödeme Sözü Kaydet" subtitle={customer ? `${customer.fullName} · ${customer.customerNo}` : undefined} wide>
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
        <InfoAlert title={PROMISE_AUTO_STATUS_TITLE} compact>
          {PROMISE_AUTO_STATUS_TEXT}
        </InfoAlert>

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

        <div className="grid gap-4 sm:grid-cols-[1fr_1fr]">
          <Field label="Tutar" error={errors.amount?.message} {...(initialAmount && amount === initialAmount ? { hint: AI_HINT } : {})}>
            <div className="relative">
              <input inputMode="decimal" placeholder="0,00" className={`${inputCls(!!errors.amount)} pr-14 text-lg font-semibold`} {...register('amount')} />
              <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm font-medium text-slate-400">{currency}</span>
            </div>
            <AiWarnings warnings={amountWarnings} />
          </Field>
          <Field label="Dosya" hint="(isteğe bağlı)">
            <select className={inputCls()} disabled={!customer} {...register('fileId')}>
              <option value="">Müşteri geneli</option>
              {(files.data?.items ?? []).map((f) => (
                <option key={f.id} value={f.id}>
                  {f.fileNo} — {f.description ?? 'açıklama yok'}
                </option>
              ))}
            </select>
          </Field>
        </div>

        <Field label="Söz tarihi" error={errors.promisedAt?.message} {...(initialPromisedAt && promisedAt === initialPromisedAt ? { hint: AI_HINT } : {})}>
          <div className="flex flex-wrap items-center gap-2">
            {QUICK_DATES.map((q) => (
              <ChoiceChip key={q.label} selected={promisedAt === q.value()} onClick={() => setValue('promisedAt', q.value(), { shouldValidate: true })}>
                {q.label}
              </ChoiceChip>
            ))}
            <input type="date" min={localDateInput()} aria-label="Söz tarihi" className={`${inputCls(!!errors.promisedAt)} !w-44`} {...register('promisedAt')} />
          </div>
          <AiWarnings warnings={dateWarnings} />
        </Field>

        <Controller
          control={control}
          name="channel"
          render={({ field }) => (
            <Field label="Söz nasıl verildi?">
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

        <div className="grid gap-4 sm:grid-cols-[12rem_1fr]">
          <Field label="Görüşme tarihi" error={errors.interviewAt?.message}>
            <input type="date" max={localDateInput()} className={inputCls(!!errors.interviewAt)} {...register('interviewAt')} />
          </Field>
          <Field label="Not" hint="(isteğe bağlı)" error={errors.note?.message}>
            <input maxLength={1000} placeholder="Örn. maaş yatınca ödeyecek" className={inputCls(!!errors.note)} {...register('note')} />
          </Field>
        </div>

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
            Sözü Kaydet
          </PrimaryButton>
        </div>
      </form>
    </DialogShell>
  );
}
