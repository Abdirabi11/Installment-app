'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';

import { buildRows, previewAllocation, useServerToday } from './collection-form/allocation-model';
import { AllocationPreview } from './collection-form/allocation-preview';
import { isConfirmationCancelled, useConfirmationStep } from '../../../_components/confirm-action-dialog';
import { DialogShell } from '../../../_components/dialog-shell';

import { applyAdvance, customerAdvancesKey, getCustomerAdvances } from '@/lib/advance-api';
import type { CustomerAdvance } from '@/lib/advance-types';
import { invalidateAfterCollectionChange } from '@/lib/collection-api';
import { COLLECTION_ERROR_MESSAGES, collectionErrorText } from '@/lib/collection-errors';
import { describeApiError } from '@/lib/errors';
import { searchFiles } from '@/lib/file-api';
import type { ReceivableFileItem } from '@/lib/file-types';
import { useIdempotencyKey } from '@/lib/idempotency';
import { formatMinorUnits } from '@/lib/money-format';
import { minorUnitsToInputValue, parseMajorAmountToMinorUnits } from '@/lib/money-input';
import { getActivePlan } from '@/lib/plan-api';

type ApplyAdvanceDialogProps = {
  customerId: string;
  currency: string;
  // From a file screen the target is that file; from the customer screen
  // the user picks one of the customer's ACTIVE files.
  fixedFile?: ReceivableFileItem;
  preselectedAdvanceId?: string;
  onClose: () => void;
};

// §9 APPLY_ADVANCE: pay a file's installments (oldest first, AUTO) from
// money the customer already holds as an advance — no new cash. What does
// not fit the file's open balance stays in the advance.
export function ApplyAdvanceDialog({ customerId, currency, fixedFile, preselectedAdvanceId, onClose }: ApplyAdvanceDialogProps) {
  const queryClient = useQueryClient();
  const { key, renew } = useIdempotencyKey();
  const today = useServerToday();

  const advances = useQuery({ queryKey: customerAdvancesKey(customerId), queryFn: () => getCustomerAdvances(customerId) });
  const usable = (advances.data?.items ?? []).filter((a) => a.status === 'AVAILABLE' && a.currency === currency);
  const [advanceId, setAdvanceId] = useState(preselectedAdvanceId ?? '');
  const advance: CustomerAdvance | undefined = usable.find((a) => a.id === advanceId) ?? (usable.length === 1 ? usable[0] : undefined);

  const files = useQuery({
    queryKey: ['files', { customerId, status: 'ACTIVE', purpose: 'apply-advance' }],
    queryFn: () => searchFiles({ customerId, status: 'ACTIVE', pageSize: 100 }),
    enabled: !fixedFile,
  });
  const candidateFiles = (files.data?.items ?? []).filter((f) => f.currency === currency);
  const [pickedFileId, setPickedFileId] = useState('');
  const targetFile = fixedFile ?? candidateFiles.find((f) => f.id === pickedFileId);

  const plan = useQuery({
    queryKey: ['plan', targetFile?.id],
    queryFn: () => getActivePlan(targetFile?.id ?? ''),
    enabled: !!targetFile,
    retry: false,
  });
  const rows = useMemo(() => (plan.data ? buildRows(plan.data, today) : []), [plan.data, today]);
  const openBalance = rows.reduce((s, r) => s + (r.remaining > 0n ? r.remaining : 0n), 0n);

  const [amountInput, setAmountInput] = useState<string | null>(null); // null: follow the suggested default
  const suggested = advance && plan.isSuccess ? (BigInt(advance.available) < openBalance ? BigInt(advance.available) : openBalance) : null;
  const amountText = amountInput ?? (suggested !== null ? minorUnitsToInputValue(suggested) : '');
  const amount = parseMajorAmountToMinorUnits(amountText);
  const amountError =
    amount === null
      ? 'Geçerli bir tutar girin.'
      : amount <= 0n
        ? 'Tutar sıfırdan büyük olmalıdır.'
        : advance && amount > BigInt(advance.available)
          ? `Bu avansta en fazla ${formatMinorUnits(advance.available, currency)} var.`
          : null;
  const preview = amountError === null && rows.length > 0 ? previewAllocation(amount, rows, { kind: 'AUTO' }, today) : null;
  const money = (v: bigint | string): string => formatMinorUnits(v.toString(), currency);

  // Applying an advance moves money between debts: confirmed with the password.
  const { confirm, dialog: confirmationDialog } = useConfirmationStep();
  const mutation = useMutation({
    mutationFn: (input: { advanceId: string; fileId: string; amount: bigint }) =>
      confirm({
        title: 'Avans uygulamasını onayla',
        summary: `${money(input.amount)} avans seçilen dosyanın açık taksitlerine uygulanacak.`,
        requirePassword: true,
        run: (confirmPassword) => applyAdvance({ advanceId: input.advanceId, fileId: input.fileId, amount: input.amount.toString() }, key, confirmPassword),
      }),
    onSuccess: (result) => {
      renew();
      void invalidateAfterCollectionChange(queryClient, result.fileId);
    },
  });

  if (mutation.isSuccess) {
    const r = mutation.data;
    return (
      <DialogShell title="Avans uygulandı">
        <div role="status" className="flex flex-col gap-3">
          <p className="rounded-md bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
            {money(r.appliedAmount)} avanstan {targetFile?.fileNo ?? 'dosya'} dosyasının taksitlerine uygulandı.
          </p>
          <AllocationPreview
            title="Taksitlere dağıtım"
            rows={rows}
            allocations={r.allocations.map((a) => ({ installmentId: a.installmentId, amount: BigInt(a.amount) }))}
            remainder={0n}
            currency={currency}
          />
          {BigInt(r.unappliedRemainder) > 0n && (
            <p className="text-sm text-slate-600">{money(r.unappliedRemainder)} dosyaya sığmadı ve avansta kaldı.</p>
          )}
        </div>
        <div className="mt-4 flex justify-end">
          <button type="button" onClick={onClose} className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800">
            Kapat
          </button>
        </div>
      </DialogShell>
    );
  }

  const noPlan = plan.isError;
  const canSubmit = !!advance && !!targetFile && plan.isSuccess && amountError === null && openBalance > 0n && !mutation.isPending;

  return (
    <DialogShell title="Avans Uygula" subtitle="Müşterinin elindeki avans, seçilen dosyanın en eski açık taksitlerine uygulanır. Yeni nakit girişi olmaz." wide>
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (canSubmit && advance && targetFile && amount !== null) mutation.mutate({ advanceId: advance.id, fileId: targetFile.id, amount });
        }}
        className="flex flex-col gap-4"
      >
        <fieldset>
          <legend className="text-sm font-medium text-slate-700">Avans</legend>
          {advances.isPending && <p className="mt-1 text-sm text-slate-500">Yükleniyor…</p>}
          {advances.isSuccess && usable.length === 0 && (
            <p className="mt-1 text-sm text-slate-500">Müşterinin {currency} cinsinden kullanılabilir avansı yok.</p>
          )}
          <div className="mt-2 flex flex-col gap-2">
            {usable.map((a) => (
              <label
                key={a.id}
                className={`flex cursor-pointer items-center justify-between gap-3 rounded-md border p-3 text-sm ${
                  advance?.id === a.id ? 'border-slate-900 ring-1 ring-slate-900' : 'border-slate-200 hover:border-slate-400'
                }`}
              >
                <span className="flex items-center gap-2">
                  <input
                    type="radio"
                    name="advance"
                    value={a.id}
                    checked={advance?.id === a.id}
                    onChange={() => {
                      setAdvanceId(a.id);
                      setAmountInput(null);
                    }}
                  />
                  <span>
                    <span className="font-medium text-slate-900">{money(a.available)}</span> kullanılabilir
                    <span className="block text-xs text-slate-500">
                      {new Date(a.createdAt).toLocaleDateString('tr-TR')}
                      {a.source ? ` · ${a.source.fileNo} dosyasındaki ${a.source.receiptNo} makbuzlu fazla ödemeden` : ''}
                    </span>
                  </span>
                </span>
                {BigInt(a.usedAmount) > 0n && <span className="text-xs text-slate-500">({money(a.amount)} tutarın {money(a.usedAmount)} kullanılmış)</span>}
              </label>
            ))}
          </div>
        </fieldset>

        {!fixedFile && (
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium text-slate-700">Uygulanacak dosya</span>
            <select
              value={pickedFileId}
              onChange={(e) => {
                setPickedFileId(e.target.value);
                setAmountInput(null);
              }}
              className="rounded-md border border-slate-300 px-3 py-2"
            >
              <option value="">Seçin…</option>
              {candidateFiles.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.fileNo} — {f.description ?? 'açıklama yok'}
                </option>
              ))}
            </select>
            {files.isSuccess && candidateFiles.length === 0 && <span className="text-xs text-slate-500">Bu para biriminde aktif dosya yok.</span>}
          </label>
        )}

        {targetFile && plan.isSuccess && (
          <p className="text-sm text-slate-600">
            {targetFile.fileNo} açık borç: <strong className="text-slate-900">{money(openBalance)}</strong>
          </p>
        )}
        {targetFile && noPlan && <p className="text-sm text-amber-700">{COLLECTION_ERROR_MESSAGES['NO_ACTIVE_PLAN']}</p>}

        {advance && targetFile && plan.isSuccess && openBalance > 0n && (
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium text-slate-700">Uygulanacak tutar ({currency})</span>
            <input inputMode="decimal" value={amountText} onChange={(e) => setAmountInput(e.target.value)} className="w-48 rounded-md border border-slate-300 px-3 py-2" />
            {amountError && <span className="text-xs text-red-600">{amountError}</span>}
          </label>
        )}

        {preview && !preview.ok && <p className="text-sm text-red-600">{collectionErrorText(preview.error.code, preview.error.message)}</p>}
        {preview?.ok && <AllocationPreview rows={rows} allocations={preview.value.allocations} remainder={0n} currency={currency} />}
        {preview?.ok && preview.value.remainder > 0n && (
          <p className="text-sm text-slate-600">{money(preview.value.remainder)} dosyanın açık borcunu aşıyor; avansta kalacak.</p>
        )}

        {mutation.isError && !isConfirmationCancelled(mutation.error) && (
          <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
            {describeApiError(mutation.error, COLLECTION_ERROR_MESSAGES)}
          </p>
        )}

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={mutation.isPending}
            className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
          >
            Vazgeç
          </button>
          <button
            type="submit"
            disabled={!canSubmit}
            className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {mutation.isPending ? 'Uygulanıyor…' : 'Avansı Uygula'}
          </button>
        </div>
      </form>
      {confirmationDialog}
    </DialogShell>
  );
}
