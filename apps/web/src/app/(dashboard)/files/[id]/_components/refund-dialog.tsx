'use client';

import { paymentMethodSchema, type PaymentMethodInput } from '@alacak-takip/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { PAYMENT_METHOD_LABELS } from './collection-form/collection-form';
import { isConfirmationCancelled, useConfirmationStep } from '../../../_components/confirm-action-dialog';
import { DialogShell } from '../../../_components/dialog-shell';

import { customerAdvancesKey, getCustomerAdvances } from '@/lib/advance-api';
import { availableIn } from '@/lib/advance-types';
import { invalidateAfterCollectionChange } from '@/lib/collection-api';
import { COLLECTION_ERROR_MESSAGES } from '@/lib/collection-errors';
import { describeApiError } from '@/lib/errors';
import { issueRefund, type RefundDto } from '@/lib/financial-api';
import type { ReceivableFileItem } from '@/lib/file-types';
import { useIdempotencyKey } from '@/lib/idempotency';
import { formatMinorUnits } from '@/lib/money-format';
import { minorUnitsToInputValue, parseMajorAmountToMinorUnits } from '@/lib/money-input';

type RefundButtonProps = { file: ReceivableFileItem };

// §13.2 Issue refund — PERM (REFUND_ISSUE): paying back money the
// customer holds as an advance (an overpayment). The ceiling is the real
// available balance from GET /customers/:id/advances, not a guess; the
// engine re-checks it under its lock.
export function RefundButton({ file }: RefundButtonProps) {
  const [open, setOpen] = useState(false);
  const advances = useQuery({ queryKey: customerAdvancesKey(file.customerId), queryFn: () => getCustomerAdvances(file.customerId) });
  const available = availableIn(advances.data, file.currency);

  return (
    <>
      <button
        type="button"
        disabled={!advances.isSuccess || available === 0n}
        title={advances.isSuccess && available === 0n ? 'Müşterinin bu para biriminde iade edilebilir avansı yok.' : undefined}
        onClick={() => setOpen(true)}
        className="rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
      >
        İade Yap
      </button>
      {open && <RefundDialog file={file} available={available} onClose={() => setOpen(false)} />}
    </>
  );
}

type RefundDialogProps = RefundButtonProps & { available: bigint; onClose: () => void };

function RefundDialog({ file, available, onClose }: RefundDialogProps) {
  const queryClient = useQueryClient();
  const { key, renew } = useIdempotencyKey();
  const [amount, setAmount] = useState(minorUnitsToInputValue(available));
  const [method, setMethod] = useState<PaymentMethodInput>('TRANSFER');
  const [reason, setReason] = useState('');
  const [tried, setTried] = useState(false);
  const money = (v: bigint | string): string => formatMinorUnits(v.toString(), file.currency);

  const minor = parseMajorAmountToMinorUnits(amount);
  const amountError =
    minor === null ? 'Geçerli bir tutar girin.' : minor <= 0n ? 'Tutar sıfırdan büyük olmalıdır.' : minor > available ? `En fazla ${money(available)} iade edilebilir.` : null;
  const reasonError = reason.trim().length === 0 ? 'İade nedenini yazın.' : null;

  // A refund is a high-risk action: the last step asks for the user's password.
  const { confirm, dialog: confirmationDialog } = useConfirmationStep();
  const mutation = useMutation({
    mutationFn: (request: { amount: bigint }) =>
      confirm({
        title: 'İadeyi onayla',
        summary: `${money(request.amount)} müşteriye iade edilecek.`,
        requirePassword: true,
        run: (confirmPassword) =>
          issueRefund(
            { customerId: file.customerId, fileId: file.id, amount: request.amount.toString(), currency: file.currency, reason: reason.trim(), method },
            key,
            confirmPassword,
          ),
      }),
    onSuccess: () => {
      renew();
      void invalidateAfterCollectionChange(queryClient, file.id);
    },
  });

  if (mutation.isSuccess) {
    const refund: RefundDto = mutation.data;
    return (
      <DialogShell title="İade kaydedildi">
        <div role="status" className="rounded-md bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {money(refund.amount)} {PAYMENT_METHOD_LABELS[refund.method]} ile iade edildi. Müşterinin avans bakiyesinden düşüldü.
        </div>
        <div className="mt-4 flex justify-end">
          <button type="button" onClick={onClose} className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800">
            Kapat
          </button>
        </div>
      </DialogShell>
    );
  }

  return (
    <DialogShell
      title="İade Yap"
      subtitle={
        <>
          Kullanılabilir avans bakiyesi: <strong className="text-slate-900">{money(available)}</strong>. İade için kimlik doğrulama kodunuz
          istenecektir.
        </>
      }
    >
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          setTried(true);
          if (amountError === null && reasonError === null && minor !== null) mutation.mutate({ amount: minor });
        }}
        className="flex flex-col gap-3"
      >
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-slate-700">Tutar ({file.currency})</span>
          <input
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            aria-invalid={tried && amountError !== null}
            className="rounded-md border border-slate-300 px-3 py-2"
          />
          {tried && amountError && <span className="text-xs text-red-600">{amountError}</span>}
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-slate-700">Ödeme yöntemi</span>
          <select value={method} onChange={(e) => setMethod(e.target.value as PaymentMethodInput)} className="rounded-md border border-slate-300 px-3 py-2">
            {paymentMethodSchema.options.map((m) => (
              <option key={m} value={m}>
                {PAYMENT_METHOD_LABELS[m]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-slate-700">İade nedeni (denetim kaydına yazılır)</span>
          <textarea rows={3} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} className="rounded-md border border-slate-300 px-3 py-2" />
          {tried && reasonError && <span className="text-xs text-red-600">{reasonError}</span>}
        </label>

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
            disabled={mutation.isPending}
            className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60"
          >
            {mutation.isPending ? 'İşleniyor…' : 'İadeyi Onayla'}
          </button>
        </div>
      </form>
      {confirmationDialog}
    </DialogShell>
  );
}
