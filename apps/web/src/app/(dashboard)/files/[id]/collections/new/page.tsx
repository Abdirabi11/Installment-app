'use client';

import { paymentMethodSchema, type PaymentMethodInput } from '@alacak-takip/shared';
import { allocate, type InstallmentSnapshot, type LocalDate } from '@alacak-takip/domain';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter, useParams } from 'next/navigation';
import { useMemo, useState } from 'react';
import { useFieldArray, useForm } from 'react-hook-form';
import { z } from 'zod';

import { postCollection } from '@/lib/collection-api';
import type { AllocationModeRequest, PostCollectionRequest, RemainderDispositionRequest } from '@/lib/collection-types';
import { getApiErrorMessage } from '@/lib/errors';
import { getFile } from '@/lib/file-api';
import { newIdempotencyKey } from '@/lib/idempotency';
import { dateInputToLocalDate } from '@/lib/local-date';
import { formatMinorUnits } from '@/lib/money-format';
import { parseMajorAmountToMinorUnits } from '@/lib/money-input';
import { getActivePlan } from '@/lib/plan-api';

const PAYMENT_METHOD_LABELS: Record<PaymentMethodInput, string> = {
  CASH: 'Nakit',
  TRANSFER: 'Havale',
  EFT: 'EFT',
  CREDIT_CARD: 'Kredi Kartı',
  CHEQUE: 'Çek',
  PROMISSORY_NOTE: 'Senet',
  OTHER: 'Diğer',
};

const todayInputValue = (): string => new Date().toISOString().slice(0, 10);
const isoDateToLocalDate = (iso: string): LocalDate => dateInputToLocalDate(iso.slice(0, 10));

// Structural validation only, same reasoning as the plan wizard's
// planStepSchema: amount/date/enum shape, not the actual allocation rules
// (INV-2/INV-3, older-overdue warning, remainder disposition) — those are
// exactly allocate()'s own guards (@alacak-takip/domain), computed live
// below as a preview so the form can't drift from what postCollection will
// actually do server-side.
const collectionFormSchema = z.object({
  amount: z
    .string()
    .regex(/^\d+(\.\d{1,2})?$/, 'Geçerli bir tutar girin')
    .refine((v) => Number(v) > 0, 'Tutar sıfırdan büyük olmalı'),
  paidAt: z.string().min(1, 'Tarih gerekli'),
  method: paymentMethodSchema,
  accountId: z.string().uuid('Geçerli bir hesap ID girin').optional().or(z.literal('')),
  description: z.string().max(1000).optional(),
  modeKind: z.enum(['AUTO', 'TARGETED', 'MANUAL']),
  targetedInstallmentId: z.string().optional(),
  manualSplits: z.array(
    z.object({
      installmentId: z.string().min(1, 'Taksit seçin'),
      amount: z.string().regex(/^\d+(\.\d{1,2})?$/, 'Geçerli bir tutar girin'),
    }),
  ),
  remainderDispositionKind: z.enum(['ADVANCE', 'REFUND', 'OFFSET']).optional(),
  offsetTargetFileId: z.string().uuid('Geçerli bir dosya ID girin').optional().or(z.literal('')),
  targetedAcknowledged: z.boolean().optional(),
});
type CollectionFormValues = z.infer<typeof collectionFormSchema>;

export default function NewCollectionPage() {
  const params = useParams<{ id: string }>();
  const fileId = params.id;
  const router = useRouter();
  const queryClient = useQueryClient();

  // Generated once on form initialization (INV-13) — every retry of this
  // same submission (including a resubmit after fixing a validation error)
  // reuses it, so an accidental double-click can never double-post.
  const [idempotencyKey] = useState(() => newIdempotencyKey());

  const fileQuery = useQuery({ queryKey: ['file', fileId], queryFn: () => getFile(fileId) });
  const planQuery = useQuery({ queryKey: ['plan', fileId], queryFn: () => getActivePlan(fileId) });

  const {
    register,
    handleSubmit,
    watch,
    control,
    formState: { errors },
  } = useForm<CollectionFormValues>({
    resolver: zodResolver(collectionFormSchema),
    defaultValues: {
      amount: '',
      paidAt: todayInputValue(),
      method: 'CASH',
      accountId: '',
      description: '',
      modeKind: 'AUTO',
      targetedInstallmentId: '',
      manualSplits: [],
      remainderDispositionKind: undefined,
      offsetTargetFileId: '',
      targetedAcknowledged: false,
    },
  });

  const { fields: splitFields, append, remove } = useFieldArray({ control, name: 'manualSplits' });
  const values = watch();

  const openInstallments = useMemo(
    () => (planQuery.data ? planQuery.data.installments.filter((i) => BigInt(i.amount) - BigInt(i.paidAmount) > 0n) : []),
    [planQuery.data],
  );

  // The exact same pure function collection.service.ts calls server-side
  // (postCollectionCore) — this preview cannot drift from what the API
  // will actually allocate.
  const preview = useMemo(() => {
    if (!planQuery.data) return null;
    const amountMinor = parseMajorAmountToMinorUnits(values.amount);
    if (amountMinor === null || amountMinor <= 0n) return null;

    const snapshot: InstallmentSnapshot[] = planQuery.data.installments.map((i) => ({
      id: i.id,
      seq: i.seq,
      dueDate: isoDateToLocalDate(i.dueDate),
      amount: BigInt(i.amount),
      paidAmount: BigInt(i.paidAmount),
    }));

    const mode: AllocationModeRequest =
      values.modeKind === 'AUTO'
        ? { kind: 'AUTO' }
        : values.modeKind === 'TARGETED'
          ? { kind: 'TARGETED', installmentId: values.targetedInstallmentId ?? '' }
          : {
              kind: 'MANUAL',
              splits: values.manualSplits.map((s) => ({
                installmentId: s.installmentId,
                amount: (parseMajorAmountToMinorUnits(s.amount) ?? 0n).toString(),
              })),
            };

    const domainMode =
      mode.kind === 'MANUAL'
        ? { kind: 'MANUAL' as const, splits: mode.splits.map((s) => ({ installmentId: s.installmentId, amount: BigInt(s.amount) })) }
        : mode;

    return allocate(amountMinor, snapshot, domainMode, isoDateToLocalDate(new Date().toISOString()));
  }, [planQuery.data, values.amount, values.modeKind, values.targetedInstallmentId, values.manualSplits]);

  const remainder = preview?.ok ? preview.value.remainder : 0n;
  const needsRemainderDisposition = remainder > 0n;
  const hasOlderOverdueWarning = preview?.ok && preview.value.warnings.some((w) => w.code === 'WARN_OLDER_OVERDUE_EXISTS');

  const mutation = useMutation({
    mutationFn: (request: PostCollectionRequest) => postCollection(fileId, request, idempotencyKey),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['plan', fileId] });
      void queryClient.invalidateQueries({
        predicate: (query) => query.queryKey[0] === 'statement' && query.queryKey.includes(fileId),
      });
      router.push(`/files/${fileId}`);
    },
  });

  const onSubmit = handleSubmit((v) => {
    const amountMinor = parseMajorAmountToMinorUnits(v.amount) ?? 0n;

    const mode: AllocationModeRequest =
      v.modeKind === 'AUTO'
        ? { kind: 'AUTO' }
        : v.modeKind === 'TARGETED'
          ? { kind: 'TARGETED', installmentId: v.targetedInstallmentId ?? '' }
          : {
              kind: 'MANUAL',
              splits: v.manualSplits.map((s) => ({
                installmentId: s.installmentId,
                amount: (parseMajorAmountToMinorUnits(s.amount) ?? 0n).toString(),
              })),
            };

    const remainderDisposition: RemainderDispositionRequest | undefined = !v.remainderDispositionKind
      ? undefined
      : v.remainderDispositionKind === 'OFFSET'
        ? { kind: 'OFFSET', targetFileId: v.offsetTargetFileId ?? '' }
        : { kind: v.remainderDispositionKind };

    const request: PostCollectionRequest = {
      amount: amountMinor.toString(),
      paidAt: dateInputToLocalDate(v.paidAt),
      method: v.method,
      mode,
      ...(v.accountId ? { accountId: v.accountId } : {}),
      ...(v.description ? { description: v.description } : {}),
      ...(remainderDisposition ? { remainderDisposition } : {}),
      ...(v.targetedAcknowledged ? { targetedAcknowledged: true } : {}),
    };

    mutation.mutate(request);
  });

  if (fileQuery.isPending || planQuery.isPending) {
    return <p className="text-sm text-slate-500">Yükleniyor…</p>;
  }
  if (fileQuery.isError) {
    return (
      <p role="alert" className="text-sm text-red-600">
        {getApiErrorMessage(fileQuery.error, 'Dosya yüklenemedi.')}
      </p>
    );
  }
  if (planQuery.isError) {
    return (
      <p role="alert" className="text-sm text-red-600">
        {getApiErrorMessage(planQuery.error, 'Bu dosya için aktif bir taksit planı bulunmuyor.')}
      </p>
    );
  }

  const file = fileQuery.data;
  const canSubmit =
    !!preview?.ok &&
    (!needsRemainderDisposition || !!values.remainderDispositionKind) &&
    (!hasOlderOverdueWarning || values.targetedAcknowledged) &&
    !mutation.isPending;

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-6">
      <h1 className="text-xl font-semibold text-slate-900">Tahsilat Al — {file.fileNo}</h1>

      <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4 rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="amount" className="block text-sm font-medium text-slate-700">
              Tutar ({file.currency})
            </label>
            <input
              id="amount"
              inputMode="decimal"
              placeholder="0.00"
              className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 shadow-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500"
              {...register('amount')}
            />
            {errors.amount && <p className="mt-1 text-sm text-red-600">{errors.amount.message}</p>}
          </div>
          <div>
            <label htmlFor="paidAt" className="block text-sm font-medium text-slate-700">
              Ödeme Tarihi
            </label>
            <input
              id="paidAt"
              type="date"
              className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 shadow-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500"
              {...register('paidAt')}
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="method" className="block text-sm font-medium text-slate-700">
              Ödeme Yöntemi
            </label>
            <select
              id="method"
              className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 shadow-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500"
              {...register('method')}
            >
              {paymentMethodSchema.options.map((m) => (
                <option key={m} value={m}>
                  {PAYMENT_METHOD_LABELS[m]}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="accountId" className="block text-sm font-medium text-slate-700">
              Hesap (ID)
            </label>
            <input
              id="accountId"
              placeholder="Boş bırakılabilir"
              className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 shadow-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500"
              {...register('accountId')}
            />
          </div>
        </div>

        <div>
          <label htmlFor="description" className="block text-sm font-medium text-slate-700">
            Açıklama
          </label>
          <input
            id="description"
            className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 shadow-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500"
            {...register('description')}
          />
        </div>

        <div className="rounded-md border border-slate-200 p-4">
          <p className="mb-3 text-sm font-medium text-slate-700">Dağıtım Modu</p>
          <div className="flex gap-4 text-sm">
            {(['AUTO', 'TARGETED', 'MANUAL'] as const).map((kind) => (
              <label key={kind} className="flex items-center gap-1.5">
                <input type="radio" value={kind} {...register('modeKind')} />
                {kind === 'AUTO' ? 'Otomatik' : kind === 'TARGETED' ? 'Hedefli' : 'Manuel'}
              </label>
            ))}
          </div>

          {values.modeKind === 'TARGETED' && (
            <div className="mt-3">
              <label htmlFor="targetedInstallmentId" className="block text-sm font-medium text-slate-700">
                Hedef Taksit
              </label>
              <select
                id="targetedInstallmentId"
                className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                {...register('targetedInstallmentId')}
              >
                <option value="">Seçin…</option>
                {openInstallments.map((i) => (
                  <option key={i.id} value={i.id}>
                    #{i.seq} — {new Date(i.dueDate).toLocaleDateString('tr-TR')} —{' '}
                    {formatMinorUnits((BigInt(i.amount) - BigInt(i.paidAmount)).toString(), file.currency)}
                  </option>
                ))}
              </select>
            </div>
          )}

          {values.modeKind === 'MANUAL' && (
            <div className="mt-3 flex flex-col gap-2">
              {splitFields.map((field, index) => (
                <div key={field.id} className="flex items-center gap-2">
                  <select className="rounded-md border border-slate-300 px-2 py-1.5 text-sm" {...register(`manualSplits.${index}.installmentId` as const)}>
                    <option value="">Taksit seçin…</option>
                    {openInstallments.map((i) => (
                      <option key={i.id} value={i.id}>
                        #{i.seq} — {formatMinorUnits((BigInt(i.amount) - BigInt(i.paidAmount)).toString(), file.currency)}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder="0.00"
                    className="w-28 rounded-md border border-slate-300 px-2 py-1.5 text-sm"
                    {...register(`manualSplits.${index}.amount` as const)}
                  />
                  <button type="button" onClick={() => remove(index)} className="text-sm text-red-600 hover:underline">
                    Sil
                  </button>
                </div>
              ))}
              <button
                type="button"
                onClick={() => append({ installmentId: '', amount: '' })}
                className="self-start rounded-md border border-slate-300 px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                + Satır Ekle
              </button>
            </div>
          )}
        </div>

        {preview && !preview.ok && (
          <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {preview.error.message}
          </p>
        )}

        {preview?.ok && (
          <div className="rounded-md border border-slate-200 p-4 text-sm">
            <p className="font-medium text-slate-700">Dağıtım Önizlemesi</p>
            <ul className="mt-2 flex flex-col gap-1 text-slate-600">
              {preview.value.allocations.map((a) => (
                <li key={a.installmentId}>
                  Taksit {openInstallments.find((i) => i.id === a.installmentId)?.seq ?? a.installmentId}:{' '}
                  {formatMinorUnits(a.amount.toString(), file.currency)}
                </li>
              ))}
              {preview.value.allocations.length === 0 && <li className="text-slate-400">Uygun taksit bulunamadı.</li>}
            </ul>
            {remainder > 0n && (
              <p className="mt-2 font-medium text-amber-700">Fazla Ödeme: {formatMinorUnits(remainder.toString(), file.currency)}</p>
            )}
          </div>
        )}

        {hasOlderOverdueWarning && (
          <div className="rounded-md border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
            <p className="font-medium">Uyarı: Daha eski gecikmiş bir taksit var</p>
            <p className="mt-1">Bu ödeme, ondan daha eski gecikmiş bir taksiti değil, hedeflenen taksiti kapsıyor.</p>
            <label className="mt-2 flex items-center gap-2">
              <input type="checkbox" {...register('targetedAcknowledged')} />
              Onaylıyorum, yine de devam et.
            </label>
          </div>
        )}

        {needsRemainderDisposition && (
          <div className="rounded-md border border-slate-200 p-4">
            <p className="mb-2 text-sm font-medium text-slate-700">Fazla Ödeme Dağıtımı</p>
            <div className="flex flex-wrap gap-4 text-sm">
              {(['ADVANCE', 'REFUND', 'OFFSET'] as const).map((kind) => (
                <label key={kind} className="flex items-center gap-1.5">
                  <input type="radio" value={kind} {...register('remainderDispositionKind')} />
                  {kind === 'ADVANCE' ? 'Alacak Olarak Sakla' : kind === 'REFUND' ? 'İade İçin İşaretle' : 'Başka Dosyaya Mahsup Et'}
                </label>
              ))}
            </div>
            {values.remainderDispositionKind === 'OFFSET' && (
              <div className="mt-2">
                <label htmlFor="offsetTargetFileId" className="block text-sm font-medium text-slate-700">
                  Hedef Dosya (ID)
                </label>
                <input
                  id="offsetTargetFileId"
                  className="mt-1 block w-full max-w-xs rounded-md border border-slate-300 px-3 py-2 text-sm"
                  {...register('offsetTargetFileId')}
                />
                {errors.offsetTargetFileId && <p className="mt-1 text-sm text-red-600">{errors.offsetTargetFileId.message}</p>}
              </div>
            )}
          </div>
        )}

        {mutation.isError && (
          <p role="alert" className="text-sm text-red-600">
            {getApiErrorMessage(mutation.error)}
          </p>
        )}

        <div className="flex justify-end gap-3">
          <button
            type="button"
            onClick={() => router.back()}
            className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Vazgeç
          </button>
          <button
            type="submit"
            disabled={!canSubmit}
            className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {mutation.isPending ? 'Kaydediliyor…' : 'Tahsilatı Kaydet'}
          </button>
        </div>
      </form>
    </div>
  );
}
