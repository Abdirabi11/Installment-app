'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';

import { buildRows, useServerToday, withAllocationsReversed, type InstallmentRow } from './collection-form/allocation-model';
import { CollectionForm, PAYMENT_METHOD_LABELS } from './collection-form/collection-form';
import { CollectionReceipt } from './collection-form/collection-receipt';
import { useConfirmationStep } from '../../../_components/confirm-action-dialog';
import { DialogShell } from '../../../_components/dialog-shell';

import { correctCollection, getCollectionDetail, invalidateAfterCollectionChange } from '@/lib/collection-api';
import { COLLECTION_ERROR_MESSAGES } from '@/lib/collection-errors';
import type { CollectionDto, CorrectionBlocker } from '@/lib/collection-types';
import { describeApiError } from '@/lib/errors';
import type { ReceivableFileItem } from '@/lib/file-types';
import { useIdempotencyKey } from '@/lib/idempotency';
import { formatMinorUnits } from '@/lib/money-format';
import { minorUnitsToInputValue } from '@/lib/money-input';
import { getActivePlan } from '@/lib/plan-api';

type CorrectCollectionDialogProps = {
  collectionId: string;
  file: ReceivableFileItem;
  onClose: () => void;
};

type Receipt = { collection: CollectionDto; rows: InstallmentRow[]; disposition: 'ADVANCE' | 'OFFSET' | 'REFUND' | null };

// §17 correction: the original is cancelled (a reversal — it is never
// edited or deleted) and the replacement is posted, in one transaction.
// CANCEL_COLLECTION — PERM.
//
// Rendered by the statement table, not inside the row's button: a
// successful correction cancels the original, the refetched statement no
// longer offers "Düzelt" on that row, and a dialog owned by the row would
// unmount — taking the receipt with it.
export function CorrectCollectionDialog({ collectionId, file, onClose }: CorrectCollectionDialogProps) {
  const queryClient = useQueryClient();
  const { key, renew } = useIdempotencyKey();
  // A correction cancels a collection: confirmed with the user's password.
  const { confirm, dialog: confirmationDialog } = useConfirmationStep();
  const today = useServerToday();
  const [reason, setReason] = useState('');
  const [reasonTouched, setReasonTouched] = useState(false);
  const [receipt, setReceipt] = useState<Receipt | null>(null);

  const detail = useQuery({ queryKey: ['collection', collectionId], queryFn: () => getCollectionDetail(collectionId) });
  const plan = useQuery({ queryKey: ['plan', file.id], queryFn: () => getActivePlan(file.id), retry: false });

  // The replacement is allocated after the original is reversed: preview
  // against the installments with the original's allocations added back.
  const rows = useMemo(
    () => (plan.data && detail.data ? withAllocationsReversed(buildRows(plan.data, today), detail.data.allocations, today) : []),
    [plan.data, detail.data, today],
  );
  const money = (v: string): string => formatMinorUnits(v, file.currency);

  if (receipt) {
    return (
      <DialogShell title="Tahsilat düzeltildi" subtitle="Eski tahsilat ters kayıtla iptal edildi; yerine aşağıdaki tahsilat kaydedildi." wide>
        <CollectionReceipt
          collection={receipt.collection}
          rowsAtSubmit={receipt.rows}
          disposition={receipt.disposition}
          fileId={file.id}
          onAnother={onClose}
          anotherLabel="Kapat"
          hideFileLink
        />
      </DialogShell>
    );
  }

  if (detail.isPending || plan.isPending) {
    return (
      <DialogShell title="Tahsilatı Düzelt">
        <p className="text-sm text-slate-500">Yükleniyor…</p>
      </DialogShell>
    );
  }

  const blockers: CorrectionBlocker[] = detail.isSuccess ? detail.data.correctionBlockers : [];
  const loadError = detail.isError ? detail.error : null;

  if (loadError || blockers.length > 0 || plan.isError) {
    return (
      <DialogShell title="Tahsilatı Düzelt">
        <div role="alert" className="rounded-md bg-amber-50 px-4 py-3 text-sm text-amber-800">
          {loadError ? (
            describeApiError(loadError, COLLECTION_ERROR_MESSAGES, 'Tahsilat yüklenemedi.')
          ) : (
            <>
              <p className="font-medium">Bu tahsilat düzeltilemez:</p>
              <ul className="mt-1 list-inside list-disc">
                {(blockers.length > 0 ? blockers : (['NO_ACTIVE_PLAN'] as const)).map((b) => (
                  <li key={b}>{COLLECTION_ERROR_MESSAGES[b] ?? b}</li>
                ))}
              </ul>
            </>
          )}
        </div>
        <div className="mt-4 flex justify-end">
          <button type="button" onClick={onClose} className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">
            Kapat
          </button>
        </div>
      </DialogShell>
    );
  }

  const original = detail.data;
  if (!original) return null;
  const reasonError = reasonTouched && reason.trim().length === 0 ? 'Düzeltme nedenini yazın.' : null;

  return (
    <DialogShell
      title="Tahsilatı Düzelt"
      wide
      subtitle={
        <>
          Düzeltilen: <span className="font-mono text-slate-900">{original.receiptNo}</span> ({original.customerName}) — {money(original.amount)},{' '}
          {new Date(original.paidAt).toLocaleDateString('tr-TR')}, {PAYMENT_METHOD_LABELS[original.method]}. Kaydettiğinizde bu tahsilat ters kayıtla iptal
          edilir ve yerine aşağıdaki kaydedilir. Kimlik doğrulama kodunuz istenecektir.
        </>
      }
    >
      {original.bankedAdvance && !original.bankedAdvance.voided && (
        <p className="mb-4 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">
          Bu tahsilatın {money(original.bankedAdvance.amount)} fazla ödemesi avans olarak tutuluyor; düzeltmede o avans iptal edilir.
        </p>
      )}
      <CollectionForm
        file={file}
        rows={rows}
        today={today}
        autoFocus={false}
        onRefreshRows={() => {
          void plan.refetch();
          void detail.refetch();
        }}
        initialValues={{
          amount: minorUnitsToInputValue(BigInt(original.amount)),
          paidAt: original.paidAt.slice(0, 10),
          method: original.method,
          description: original.description ?? '',
        }}
        submit={async (request, rowsAtSubmit) => {
          const collection = await confirm({
            title: 'Düzeltmeyi onayla',
            summary: 'Eski tahsilat ters kayıtla iptal edilecek ve yerine bu tahsilat kaydedilecek.',
            requirePassword: true,
            run: (confirmPassword) => correctCollection(file.id, collectionId, { ...request, reason: reason.trim() }, key, confirmPassword),
          });
          renew();
          setReceipt({ collection, rows: rowsAtSubmit, disposition: request.remainderDisposition?.kind ?? null });
          void invalidateAfterCollectionChange(queryClient, file.id);
        }}
        extraFields={
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium text-slate-700">Düzeltme nedeni (denetim kaydına yazılır)</span>
            <textarea
              rows={2}
              maxLength={1000}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              onBlur={() => setReasonTouched(true)}
              aria-invalid={reasonError !== null}
              className="rounded-md border border-slate-300 px-3 py-2"
            />
            {reasonError && <span className="text-xs text-red-600">{reasonError}</span>}
          </label>
        }
        extraValid={() => {
          setReasonTouched(true);
          return reason.trim().length > 0;
        }}
        submitLabel={() => 'Düzeltmeyi Kaydet'}
        cancel={
          <button type="button" onClick={onClose} className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">
            Vazgeç
          </button>
        }
      />
      {confirmationDialog}
    </DialogShell>
  );
}
