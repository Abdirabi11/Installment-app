'use client';

import { paymentMethodSchema, type PaymentMethodInput } from '@alacak-takip/shared';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useMemo, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';

import { AllocationPreview } from './_components/allocation-preview';
import { buildMode, buildRows, olderOverdueThan, previewAllocation, readManual, type InstallmentRow, type ModeKind } from './_components/allocation-model';
import { CollectionReceipt } from './_components/collection-receipt';
import { collectionFormSchema, type CollectionFormValues } from './_components/form-schema';
import { ManualSplitTable } from './_components/manual-split-table';
import { RemainderDisposition } from './_components/remainder-disposition';
import { TargetedWarningModal } from './_components/targeted-warning-modal';

import { invalidateAfterCollectionChange, postCollection } from '@/lib/collection-api';
import { COLLECTION_ERROR_MESSAGES, collectionErrorText } from '@/lib/collection-errors';
import type { CollectionDto, PostCollectionRequest } from '@/lib/collection-types';
import { describeApiError, getApiErrorCode } from '@/lib/errors';
import { getFile, searchFiles } from '@/lib/file-api';
import { useIdempotencyKey } from '@/lib/idempotency';
import { dateInputToLocalDate, formatLocalDate, localDateToDateInput, localTodayInput, utcToday } from '@/lib/local-date';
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

const MODES: ReadonlyArray<{ kind: ModeKind; title: string; body: string }> = [
  { kind: 'AUTO', title: 'Otomatik', body: 'En eski vadeli açık taksitten başlayarak kapatır. Önerilen.' },
  { kind: 'TARGETED', title: 'Hedefli', body: 'Müşterinin belirttiği taksite öder; artan kısım en eskiden devam eder.' },
  { kind: 'MANUAL', title: 'Manuel', body: 'Hangi taksite ne kadar gideceğini siz belirlersiniz; toplam tutara eşit olmalı.' },
];

const inputClass = (invalid: boolean): string =>
  `mt-1 block w-full rounded-md border px-3 py-2 shadow-sm focus:outline-none focus:ring-1 ${
    invalid ? 'border-red-400 focus:ring-red-400' : 'border-slate-300 focus:border-slate-500 focus:ring-slate-500'
  }`;

const defaultValues = (): CollectionFormValues => ({
  amount: '',
  paidAt: localTodayInput(),
  method: 'CASH',
  description: '',
  modeKind: 'AUTO',
  targetedInstallmentId: '',
  dispositionKind: '',
  offsetTargetFileId: '',
});

type Receipt = { collection: CollectionDto; rows: InstallmentRow[]; disposition: 'ADVANCE' | 'OFFSET' | 'REFUND' | null };

// §9 / Sprint 4 — posting a collection. The preview runs the same pure
// allocate() (@alacak-takip/domain) the server runs inside the posting
// transaction; the server re-reads the installments under a row lock and
// its answer is final (shown on the receipt).
//
// One Idempotency-Key per intended posting (INV-13): reused for every retry
// of it — a double-click, a network retry, the resubmit after the TARGETED
// acknowledgement or after choosing a remainder disposition — and renewed
// only once the posting has succeeded, for "Yeni Tahsilat".
export default function NewCollectionPage() {
  const { id: fileId } = useParams<{ id: string }>();
  const queryClient = useQueryClient();
  const { key: idempotencyKey, renew } = useIdempotencyKey();

  const fileQuery = useQuery({ queryKey: ['file', fileId], queryFn: () => getFile(fileId) });
  const planQuery = useQuery({ queryKey: ['plan', fileId], queryFn: () => getActivePlan(fileId) });

  const {
    register,
    handleSubmit,
    watch,
    setValue,
    reset,
    formState: { errors },
  } = useForm<CollectionFormValues>({ resolver: zodResolver(collectionFormSchema), defaultValues: defaultValues() });

  const [manualInputs, setManualInputs] = useState<Record<string, string>>({});
  const [serverWantsDisposition, setServerWantsDisposition] = useState(false);
  const [warningOpen, setWarningOpen] = useState(false);
  const [triedSubmit, setTriedSubmit] = useState(false);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const rowsAtSubmit = useRef<InstallmentRow[]>([]);

  const values = watch();
  // Keyed by the date string so the memo below changes when the (server)
  // day does, not on every render.
  const todayKey = localDateToDateInput(utcToday());
  const today = useMemo(() => dateInputToLocalDate(todayKey), [todayKey]);
  const rows = useMemo(() => (planQuery.data ? buildRows(planQuery.data, today) : []), [planQuery.data, today]);
  const openRows = useMemo(() => rows.filter((r) => r.remaining > 0n), [rows]);
  const totalRemaining = openRows.reduce((s, r) => s + r.remaining, 0n);
  const overdueRemaining = openRows.filter((r) => r.overdue).reduce((s, r) => s + r.remaining, 0n);

  const amount = parseMajorAmountToMinorUnits(values.amount);
  const manual = readManual(openRows, manualInputs);
  const manualHasIssues = values.modeKind === 'MANUAL' && Object.keys(manual.issues).length > 0;
  const mode = buildMode(values.modeKind, values.targetedInstallmentId, manual);
  const preview = manualHasIssues ? null : previewAllocation(amount, rows, mode, today);
  const previewRemainder = preview?.ok ? preview.value.remainder : 0n;
  const needsDisposition = previewRemainder > 0n || serverWantsDisposition;
  const hasOlderOverdueWarning = !!preview?.ok && preview.value.warnings.some((w) => w.code === 'WARN_OLDER_OVERDUE_EXISTS');
  const olderOverdue = values.modeKind === 'TARGETED' ? olderOverdueThan(rows, values.targetedInstallmentId) : [];

  const file = fileQuery.data;
  // OFFSET targets: the same customer's other ACTIVE files in the same
  // currency. The list endpoint is already scoped to what this user may
  // see — the same scope the server re-checks on the target (§13.1).
  const offsetQuery = useQuery({
    queryKey: ['files', { customerId: file?.customerId, status: 'ACTIVE', purpose: 'offset' }],
    queryFn: () => searchFiles({ customerId: file?.customerId ?? '', status: 'ACTIVE', pageSize: 100 }),
    enabled: !!file && needsDisposition,
  });
  const offsetFiles = offsetQuery.data?.items.filter((f) => f.id !== fileId && f.currency === file?.currency);

  const mutation = useMutation({
    mutationFn: (request: PostCollectionRequest) => postCollection(fileId, request, idempotencyKey),
    onSuccess: (collection, request) => {
      renew();
      setWarningOpen(false);
      setReceipt({ collection, rows: rowsAtSubmit.current, disposition: request.remainderDisposition?.kind ?? null });
      void invalidateAfterCollectionChange(queryClient, fileId);
    },
    onError: (error) => {
      // The file changed between preview and post (another payment, a new
      // day): refresh what the preview is built from, then ask for what
      // the server now needs — with the same key, nothing was posted.
      const code = getApiErrorCode(error);
      if (code === 'OLDER_OVERDUE_REQUIRES_ACKNOWLEDGEMENT') {
        void planQuery.refetch();
        setWarningOpen(true);
      } else if (code === 'REMAINDER_DISPOSITION_REQUIRED') {
        void planQuery.refetch();
        setServerWantsDisposition(true);
      } else {
        setWarningOpen(false);
      }
    },
  });

  const offsetMissing = needsDisposition && values.dispositionKind === 'OFFSET' && !values.offsetTargetFileId;

  const submit = (acknowledged: boolean): void => {
    void handleSubmit((v) => {
      setTriedSubmit(true);
      if (!preview?.ok) return;
      if (needsDisposition && (v.dispositionKind === '' || offsetMissing)) return;
      if (hasOlderOverdueWarning && !acknowledged) {
        setWarningOpen(true);
        return;
      }
      const amountMinor = parseMajorAmountToMinorUnits(v.amount) ?? 0n;
      const request: PostCollectionRequest = {
        amount: amountMinor.toString(),
        paidAt: dateInputToLocalDate(v.paidAt),
        method: v.method,
        mode:
          v.modeKind === 'MANUAL'
            ? { kind: 'MANUAL', splits: manual.splits.map((s) => ({ installmentId: s.installmentId, amount: s.amount.toString() })) }
            : v.modeKind === 'TARGETED'
              ? { kind: 'TARGETED', installmentId: v.targetedInstallmentId }
              : { kind: 'AUTO' },
        ...(v.description ? { description: v.description } : {}),
        ...(needsDisposition && v.dispositionKind !== ''
          ? {
              remainderDisposition:
                v.dispositionKind === 'OFFSET' ? { kind: 'OFFSET', targetFileId: v.offsetTargetFileId } : { kind: v.dispositionKind },
            }
          : {}),
        ...(acknowledged ? { targetedAcknowledged: true } : {}),
      };
      rowsAtSubmit.current = rows;
      mutation.mutate(request);
    })();
  };

  const startAnother = (): void => {
    reset(defaultValues());
    setManualInputs({});
    setServerWantsDisposition(false);
    setTriedSubmit(false);
    setReceipt(null);
    mutation.reset();
  };

  // ── Loading / unusable states ──
  if (fileQuery.isPending || planQuery.isPending) return <p className="text-sm text-slate-500">Yükleniyor…</p>;
  if (fileQuery.isError) {
    return (
      <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
        {describeApiError(fileQuery.error, COLLECTION_ERROR_MESSAGES, 'Dosya yüklenemedi.')}
      </p>
    );
  }
  const currentFile = fileQuery.data;
  const header = (
    <div>
      <Link href={`/files/${fileId}`} className="text-sm text-slate-500 hover:text-slate-900">
        ← {currentFile.fileNo}
      </Link>
      <h1 className="mt-1 text-xl font-semibold text-slate-900">Tahsilat Al — {currentFile.fileNo}</h1>
    </div>
  );
  // The receipt outranks every state check below: a posting that pays the
  // file off makes it COMPLETED (and its plan no longer ACTIVE) — the
  // refetch after success must not replace the receipt with "not active".
  if (receipt) {
    return (
      <div className="mx-auto flex max-w-3xl flex-col gap-4">
        {header}
        <CollectionReceipt
          collection={receipt.collection}
          rowsAtSubmit={receipt.rows}
          disposition={receipt.disposition}
          fileId={fileId}
          onAnother={startAnother}
        />
      </div>
    );
  }

  const noPlan = planQuery.isError && isAxiosError(planQuery.error) && planQuery.error.response?.status === 404;
  if (planQuery.isError && !noPlan) {
    return (
      <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
        {describeApiError(planQuery.error, COLLECTION_ERROR_MESSAGES, 'Taksit planı yüklenemedi.')}
      </p>
    );
  }
  if (currentFile.status !== 'ACTIVE' || noPlan) {
    return (
      <div className="mx-auto flex max-w-3xl flex-col gap-4">
        {header}
        <p className="rounded-md border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-600">
          {currentFile.status !== 'ACTIVE' ? COLLECTION_ERROR_MESSAGES['FILE_NOT_ACTIVE'] : COLLECTION_ERROR_MESSAGES['NO_ACTIVE_PLAN']}
        </p>
      </div>
    );
  }

  const money = (v: bigint): string => formatMinorUnits(v.toString(), currentFile.currency);
  const serverError =
    mutation.isError && getApiErrorCode(mutation.error) !== 'OLDER_OVERDUE_REQUIRES_ACKNOWLEDGEMENT'
      ? describeApiError(mutation.error, COLLECTION_ERROR_MESSAGES)
      : null;
  const blockedReason =
    amount === null || amount <= 0n
      ? 'Tutarı girin.'
      : values.modeKind === 'TARGETED' && !values.targetedInstallmentId
        ? 'Hedef taksiti seçin.'
        : values.modeKind === 'MANUAL' && manual.splits.length === 0 && !manualHasIssues
          ? 'Taksitlere dağıtılacak tutarları girin.'
          : null;

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6">
      {header}

      <dl className="grid grid-cols-2 gap-4 rounded-lg border border-slate-200 bg-white p-4 text-sm shadow-sm sm:grid-cols-3">
        <div>
          <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">Kalan borç</dt>
          <dd className="mt-1 font-semibold text-slate-900">{money(totalRemaining)}</dd>
        </div>
        <div>
          <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">Gecikmiş</dt>
          <dd className={`mt-1 font-semibold ${overdueRemaining > 0n ? 'text-red-700' : 'text-slate-900'}`}>{money(overdueRemaining)}</dd>
        </div>
        <div>
          <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">Açık taksit</dt>
          <dd className="mt-1 font-semibold text-slate-900">
            {openRows.length} / {rows.length}
          </dd>
        </div>
      </dl>

      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          submit(false);
        }}
        className="flex flex-col gap-5 rounded-lg border border-slate-200 bg-white p-6 shadow-sm"
      >
        {/* ── Payment ── */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div>
            <label htmlFor="amount" className="block text-sm font-medium text-slate-700">
              Tutar ({currentFile.currency})
            </label>
            <input id="amount" inputMode="decimal" placeholder="0.00" autoFocus className={inputClass(!!errors.amount)} {...register('amount')} />
            {errors.amount && <p className="mt-1 text-sm text-red-600">{errors.amount.message}</p>}
          </div>
          <div>
            <label htmlFor="paidAt" className="block text-sm font-medium text-slate-700">
              Ödeme Tarihi
            </label>
            <input id="paidAt" type="date" max={localTodayInput()} className={inputClass(!!errors.paidAt)} {...register('paidAt')} />
            {errors.paidAt && <p className="mt-1 text-sm text-red-600">{errors.paidAt.message}</p>}
          </div>
          <div>
            <label htmlFor="method" className="block text-sm font-medium text-slate-700">
              Ödeme Yöntemi
            </label>
            <select id="method" className={inputClass(false)} {...register('method')}>
              {paymentMethodSchema.options.map((m) => (
                <option key={m} value={m}>
                  {PAYMENT_METHOD_LABELS[m]}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div>
          <label htmlFor="description" className="block text-sm font-medium text-slate-700">
            Açıklama <span className="font-normal text-slate-400">(isteğe bağlı)</span>
          </label>
          <input id="description" className={inputClass(!!errors.description)} {...register('description')} />
          {errors.description && <p className="mt-1 text-sm text-red-600">{errors.description.message}</p>}
        </div>

        {/* ── Allocation mode ── */}
        <fieldset>
          <legend className="text-sm font-medium text-slate-700">Dağıtım</legend>
          <div className="mt-2 grid gap-2 sm:grid-cols-3">
            {MODES.map((m) => (
              <label
                key={m.kind}
                className={`flex cursor-pointer flex-col gap-1 rounded-md border p-3 text-sm ${
                  values.modeKind === m.kind ? 'border-slate-900 ring-1 ring-slate-900' : 'border-slate-200 hover:border-slate-400'
                }`}
              >
                <span className="flex items-center gap-2 font-medium text-slate-900">
                  <input type="radio" value={m.kind} {...register('modeKind')} />
                  {m.title}
                </span>
                <span className="text-xs text-slate-600">{m.body}</span>
              </label>
            ))}
          </div>

          {values.modeKind === 'TARGETED' && (
            <div className="mt-3">
              <label htmlFor="targetedInstallmentId" className="block text-sm font-medium text-slate-700">
                Hedef taksit
              </label>
              <select id="targetedInstallmentId" className={inputClass(false)} {...register('targetedInstallmentId')}>
                <option value="">Seçin…</option>
                {openRows.map((r) => (
                  <option key={r.id} value={r.id}>
                    #{r.seq} — vade {formatLocalDate(r.dueDate)} — kalan {money(r.remaining)}
                    {r.overdue ? ' — GECİKMİŞ' : ''}
                  </option>
                ))}
              </select>
              {hasOlderOverdueWarning && (
                <p className="mt-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">
                  Bu taksitten daha eski {olderOverdue.length} gecikmiş taksit var. Kaydederken onayınız istenecek.
                </p>
              )}
            </div>
          )}

          {values.modeKind === 'MANUAL' && (
            <ManualSplitTable
              rows={openRows}
              inputs={manualInputs}
              manual={manual}
              amount={amount}
              currency={currentFile.currency}
              onChange={(id, value) => setManualInputs((prev) => ({ ...prev, [id]: value }))}
            />
          )}
        </fieldset>

        {/* ── Preview ── */}
        {/* MANUAL sum mismatch is already spelled out under the split table. */}
        {preview && !preview.ok && preview.error.code !== 'MANUAL_SPLIT_SUM_MISMATCH' && (
          <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {collectionErrorText(preview.error.code, preview.error.message)}
          </p>
        )}
        {preview?.ok && (
          <AllocationPreview rows={rows} allocations={preview.value.allocations} remainder={preview.value.remainder} currency={currentFile.currency} />
        )}

        {/* ── Remainder (INV-7) ── */}
        {needsDisposition && (
          <RemainderDisposition
            remainder={previewRemainder > 0n ? previewRemainder : null}
            currency={currentFile.currency}
            selected={values.dispositionKind}
            register={register}
            offsetFiles={offsetQuery.isSuccess ? offsetFiles : undefined}
            offsetError={triedSubmit && offsetMissing ? 'Mahsup edilecek dosyayı seçin.' : undefined}
            showRequired={triedSubmit}
          />
        )}

        {serverError && (
          <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
            {serverError}
          </p>
        )}

        <div className="flex flex-col items-end gap-1 border-t border-slate-100 pt-4">
          <div className="flex gap-3">
            <Link href={`/files/${fileId}`} className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">
              Vazgeç
            </Link>
            <button
              type="submit"
              disabled={mutation.isPending || !preview?.ok}
              className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {mutation.isPending ? 'Kaydediliyor…' : amount && amount > 0n ? `${money(amount)} Tahsil Et` : 'Tahsilatı Kaydet'}
            </button>
          </div>
          {!preview?.ok && blockedReason && <p className="text-xs text-slate-500">{blockedReason}</p>}
        </div>
      </form>

      {warningOpen && (
        <TargetedWarningModal
          target={rows.find((r) => r.id === values.targetedInstallmentId)}
          olderOverdue={olderOverdue}
          currency={currentFile.currency}
          pending={mutation.isPending}
          onConfirm={() => submit(true)}
          onSwitchToAuto={() => {
            setValue('modeKind', 'AUTO');
            setWarningOpen(false);
            mutation.reset();
          }}
          onCancel={() => {
            setWarningOpen(false);
            mutation.reset();
          }}
        />
      )}
    </div>
  );
}
