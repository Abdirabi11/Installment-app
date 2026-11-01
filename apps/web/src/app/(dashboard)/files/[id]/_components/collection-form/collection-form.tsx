'use client';

import { paymentMethodSchema, type PaymentMethodInput } from '@alacak-takip/shared';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useMemo, useState, type ReactNode } from 'react';
import { useForm } from 'react-hook-form';

import { isConfirmationCancelled } from '../../../../_components/confirm-action-dialog';
import { AllocationPreview } from './allocation-preview';
import { buildMode, olderOverdueThan, previewAllocation, readManual, type InstallmentRow, type ModeKind } from './allocation-model';
import { collectionFormSchema, type CollectionFormValues } from './form-schema';
import { ManualSplitTable } from './manual-split-table';
import { RemainderDisposition } from './remainder-disposition';
import { TargetedWarningModal } from './targeted-warning-modal';

import { COLLECTION_ERROR_MESSAGES, collectionErrorText } from '@/lib/collection-errors';
import type { PostCollectionRequest } from '@/lib/collection-types';
import { describeApiError, getApiErrorCode } from '@/lib/errors';
import { searchFiles } from '@/lib/file-api';
import type { ReceivableFileItem } from '@/lib/file-types';
import { BACKDATE_WINDOW_DAYS, daysBack, isPostingSupervisor, MIN_BACKDATE_REASON_LENGTH } from '@/lib/collection-rules';
import { dateInputToLocalDate, formatLocalDate, localTodayInput } from '@/lib/local-date';
import { formatMinorUnits } from '@/lib/money-format';
import { parseMajorAmountToMinorUnits } from '@/lib/money-input';
import { canApplyAdvance } from '@/lib/permissions';
import { useAuthStore } from '@/store/auth.store';

export const PAYMENT_METHOD_LABELS: Record<PaymentMethodInput, string> = {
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

export const defaultCollectionValues = (): CollectionFormValues => ({
  amount: '',
  paidAt: localTodayInput(),
  method: 'CASH',
  description: '',
  modeKind: 'AUTO',
  targetedInstallmentId: '',
  dispositionKind: '',
  backdateReason: '',
  offsetTargetFileId: '',
});

type CollectionFormProps = {
  file: ReceivableFileItem;
  // The installments this posting allocates against. For a correction:
  // the plan as it will be once the original is reversed.
  rows: InstallmentRow[];
  today: Parameters<typeof previewAllocation>[3];
  // The server said the file changed since the preview (another payment,
  // a new day): refresh `rows`.
  onRefreshRows: () => void;
  // Sends the request; throws the API error on failure. Success is the
  // caller's (receipt, key renewal, cache invalidation).
  submit: (request: PostCollectionRequest, rowsAtSubmit: InstallmentRow[]) => Promise<void>;
  initialValues?: Partial<CollectionFormValues>;
  submitLabel: (amount: bigint | null) => string;
  // Caller-owned fields rendered above the buttons (e.g. a correction's
  // reason) and their check; false blocks the submit.
  extraFields?: ReactNode;
  extraValid?: () => boolean;
  cancel: ReactNode;
  autoFocus?: boolean;
};

// The collection posting form (§9) — used for a new posting and for the
// replacement in a correction (§17). The preview runs the same pure
// allocate() (@alacak-takip/domain) the server runs inside the posting
// transaction; the server re-reads the installments under a row lock and
// its answer is final.
export function CollectionForm({
  file,
  rows,
  today,
  onRefreshRows,
  submit: send,
  initialValues,
  submitLabel,
  extraFields,
  extraValid,
  cancel,
  autoFocus = true,
}: CollectionFormProps) {
  const {
    register,
    handleSubmit,
    watch,
    setValue,
    formState: { errors },
  } = useForm<CollectionFormValues>({
    resolver: zodResolver(collectionFormSchema),
    defaultValues: { ...defaultCollectionValues(), ...initialValues },
  });

  const [manualInputs, setManualInputs] = useState<Record<string, string>>({});
  const [serverWantsDisposition, setServerWantsDisposition] = useState(false);
  const [warningOpen, setWarningOpen] = useState(false);
  const [triedSubmit, setTriedSubmit] = useState(false);
  const role = useAuthStore((s) => s.user?.role);

  const values = watch();
  const openRows = useMemo(() => rows.filter((r) => r.remaining > 0n), [rows]);
  const amount = parseMajorAmountToMinorUnits(values.amount);
  const manual = readManual(openRows, manualInputs);
  const manualHasIssues = values.modeKind === 'MANUAL' && Object.keys(manual.issues).length > 0;
  const mode = buildMode(values.modeKind, values.targetedInstallmentId, manual);
  const preview = manualHasIssues ? null : previewAllocation(amount, rows, mode, today);
  const previewRemainder = preview?.ok ? preview.value.remainder : 0n;
  const needsDisposition = previewRemainder > 0n || serverWantsDisposition;
  const hasOlderOverdueWarning = !!preview?.ok && preview.value.warnings.some((w) => w.code === 'WARN_OLDER_OVERDUE_EXISTS');
  const olderOverdue = values.modeKind === 'TARGETED' ? olderOverdueThan(rows, values.targetedInstallmentId) : [];

  // OFFSET targets: the same customer's other ACTIVE files in the same
  // currency. The list endpoint is already scoped to what this user may
  // see — the same scope the server re-checks on the target (§13.1).
  const offsetQuery = useQuery({
    queryKey: ['files', { customerId: file.customerId, status: 'ACTIVE', purpose: 'offset' }],
    queryFn: () => searchFiles({ customerId: file.customerId, status: 'ACTIVE', pageSize: 100 }),
    enabled: needsDisposition && canApplyAdvance(role),
  });
  const offsetFiles = offsetQuery.data?.items.filter((f) => f.id !== file.id && f.currency === file.currency);

  const mutation = useMutation({
    mutationFn: (args: { request: PostCollectionRequest; rows: InstallmentRow[] }) => send(args.request, args.rows),
    onSuccess: () => setWarningOpen(false),
    onError: (error) => {
      // The file changed between preview and post: refresh what the preview
      // is built from, then ask for what the server now needs. Nothing was
      // posted, so the retry reuses the caller's Idempotency-Key.
      const code = getApiErrorCode(error);
      if (code === 'OLDER_OVERDUE_REQUIRES_ACKNOWLEDGEMENT') {
        onRefreshRows();
        setWarningOpen(true);
      } else if (code === 'REMAINDER_DISPOSITION_REQUIRED') {
        onRefreshRows();
        setServerWantsDisposition(true);
      } else {
        setWarningOpen(false);
      }
    },
  });

  const offsetMissing = needsDisposition && values.dispositionKind === 'OFFSET' && !values.offsetTargetFileId;

  // Backdating past the window: supervisors must give a reason; agents
  // cannot (the server refuses either way — this explains it up front).
  const supervisor = isPostingSupervisor(role);
  const backdated = /^\d{4}-\d{2}-\d{2}$/.test(values.paidAt) && daysBack(values.paidAt, localTodayInput()) > BACKDATE_WINDOW_DAYS;
  const backdateReasonMissing = backdated && supervisor && values.backdateReason.trim().length < MIN_BACKDATE_REASON_LENGTH;
  const backdateBlocked = backdated && !supervisor;

  const submit = (acknowledged: boolean): void => {
    void handleSubmit((v) => {
      setTriedSubmit(true);
      const extraOk = extraValid ? extraValid() : true;
      if (!preview?.ok || !extraOk) return;
      if (needsDisposition && (v.dispositionKind === '' || offsetMissing)) return;
      if (backdateBlocked || backdateReasonMissing) return;
      if (hasOlderOverdueWarning && !acknowledged) {
        setWarningOpen(true);
        return;
      }
      const request: PostCollectionRequest = {
        amount: (parseMajorAmountToMinorUnits(v.amount) ?? 0n).toString(),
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
        ...(backdated && v.backdateReason.trim() ? { backdateReason: v.backdateReason.trim() } : {}),
      };
      mutation.mutate({ request, rows });
    })();
  };

  const money = (v: bigint): string => formatMinorUnits(v.toString(), file.currency);
  const serverError =
    // A closed password confirmation sent nothing: nothing to show.
    mutation.isError && !isConfirmationCancelled(mutation.error) && getApiErrorCode(mutation.error) !== 'OLDER_OVERDUE_REQUIRES_ACKNOWLEDGEMENT'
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
    <>
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          submit(false);
        }}
        className="flex flex-col gap-5"
      >
        {/* ── Payment ── */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div>
            <label htmlFor="amount" className="block text-sm font-medium text-slate-700">
              Tutar ({file.currency})
            </label>
            <input id="amount" inputMode="decimal" placeholder="0,00" autoFocus={autoFocus} className={inputClass(!!errors.amount)} {...register('amount')} />
            {errors.amount && <p className="mt-1 text-sm text-red-600">{errors.amount.message}</p>}
          </div>
          <div>
            <label htmlFor="paidAt" className="block text-sm font-medium text-slate-700">
              Ödeme Tarihi
            </label>
            <input id="paidAt" type="date" max={localTodayInput()} className={inputClass(!!errors.paidAt || backdateBlocked)} {...register('paidAt')} />
            {errors.paidAt && <p className="mt-1 text-sm text-red-600">{errors.paidAt.message}</p>}
            {backdateBlocked && (
              <p role="alert" className="mt-1 text-sm text-red-600">
                {BACKDATE_WINDOW_DAYS} günden eski tarihli tahsilatı yalnızca şube müdürü, muhasebe veya genel müdür girebilir.
              </p>
            )}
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
        {backdated && supervisor && (
          <div className="rounded-md border border-amber-300 bg-amber-50/60 p-3">
            <label htmlFor="backdateReason" className="block text-sm font-medium text-amber-900">
              Geriye tarihleme gerekçesi
            </label>
            <p className="mt-0.5 text-xs text-amber-800">
              Ödeme tarihi {daysBack(values.paidAt, localTodayInput())} gün önce. Neden bugün girildiğini yazın — gerekçe denetim kaydında saklanır.
            </p>
            <textarea
              id="backdateReason"
              rows={2}
              className={`${inputClass(triedSubmit && backdateReasonMissing)} mt-2`}
              {...register('backdateReason')}
            />
            {triedSubmit && backdateReasonMissing && (
              <p className="mt-1 text-sm text-red-600">En az {MIN_BACKDATE_REASON_LENGTH} karakterlik bir gerekçe girin.</p>
            )}
          </div>
        )}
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
              currency={file.currency}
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
          <AllocationPreview rows={rows} allocations={preview.value.allocations} remainder={preview.value.remainder} currency={file.currency} />
        )}

        {/* ── Remainder (INV-7) ── */}
        {needsDisposition && (
          <RemainderDisposition
            allowRefund={supervisor}
            allowOffset={canApplyAdvance(role)}
            remainder={previewRemainder > 0n ? previewRemainder : null}
            currency={file.currency}
            selected={values.dispositionKind}
            register={register}
            offsetFiles={offsetQuery.isSuccess ? offsetFiles : undefined}
            offsetError={triedSubmit && offsetMissing ? 'Mahsup edilecek dosyayı seçin.' : undefined}
            showRequired={triedSubmit}
          />
        )}

        {extraFields}

        {serverError && (
          <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
            {serverError}
          </p>
        )}

        <div className="flex flex-col items-end gap-1 border-t border-slate-100 pt-4">
          <div className="flex gap-3">
            {cancel}
            <button
              type="submit"
              disabled={mutation.isPending || !preview?.ok}
              className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {mutation.isPending ? 'Kaydediliyor…' : submitLabel(amount)}
            </button>
          </div>
          {!preview?.ok && blockedReason && <p className="text-xs text-slate-500">{blockedReason}</p>}
        </div>
      </form>

      {warningOpen && (
        <TargetedWarningModal
          target={rows.find((r) => r.id === values.targetedInstallmentId)}
          olderOverdue={olderOverdue}
          currency={file.currency}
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
    </>
  );
}
