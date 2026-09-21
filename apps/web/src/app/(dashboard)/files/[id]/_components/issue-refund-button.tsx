'use client';

import { paymentMethodSchema, type PaymentMethodInput } from '@alacak-takip/shared';
import { toMajorUnitsString, money, parseCurrency } from '@alacak-takip/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { issueRefund } from '@/lib/financial-api';
import { getApiErrorMessage } from '@/lib/errors';
import { newIdempotencyKey } from '@/lib/idempotency';
import { parseMajorAmountToMinorUnits } from '@/lib/money-input';
import { isStepUpRequiredError } from '@/lib/step-up';

const PAYMENT_METHOD_LABELS: Record<PaymentMethodInput, string> = {
  CASH: 'Nakit',
  TRANSFER: 'Havale',
  EFT: 'EFT',
  CREDIT_CARD: 'Kredi Kartı',
  CHEQUE: 'Çek',
  PROMISSORY_NOTE: 'Senet',
  OTHER: 'Diğer',
};

type IssueRefundButtonProps = {
  customerId: string;
  fileId: string;
  currency: string;
  // Prefilled from the ADVANCE_IN ledger line's credit (the overpayment
  // amount) — there's no GET endpoint for the customer's actual available
  // CustomerAdvance balance (§ nothing exposes it), so this is a starting
  // point the user can adjust, not a validated ceiling; the server is the
  // real check (422 INSUFFICIENT_ADVANCE_BALANCE if too high).
  suggestedAmount: string;
  requestStepUp: () => Promise<void>;
};

export function IssueRefundButton({ customerId, fileId, currency, suggestedAmount, requestStepUp }: IssueRefundButtonProps) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<PaymentMethodInput>('TRANSFER');
  const [reason, setReason] = useState('');
  const [idempotencyKey, setIdempotencyKey] = useState('');

  const mutation = useMutation({
    mutationFn: async (): Promise<void> => {
      const amountMinor = parseMajorAmountToMinorUnits(amount);
      if (amountMinor === null || amountMinor <= 0n) {
        throw new Error('Geçerli bir tutar girin');
      }
      const request = { customerId, fileId, amount: amountMinor.toString(), currency, reason, method };
      const attempt = () => issueRefund(request, idempotencyKey);
      try {
        await attempt();
      } catch (err) {
        if (isStepUpRequiredError(err)) {
          await requestStepUp();
          await attempt();
          return;
        }
        throw err;
      }
    },
    onSuccess: () => {
      setOpen(false);
      void queryClient.invalidateQueries({
        predicate: (query) => query.queryKey[0] === 'statement' && query.queryKey.includes(fileId),
      });
    },
  });

  const openDialog = (): void => {
    setIdempotencyKey(newIdempotencyKey());
    setAmount(toMajorUnitsString(money(BigInt(suggestedAmount), parseCurrency(currency))));
    setMethod('TRANSFER');
    setReason('');
    mutation.reset();
    setOpen(true);
  };

  return (
    <>
      <button type="button" onClick={openDialog} className="text-sm font-medium text-slate-900 underline-offset-2 hover:underline">
        İade Et
      </button>

      {open && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-md rounded-lg bg-white p-6 shadow-lg">
            <h2 className="text-lg font-semibold text-slate-900">Fazla Ödeme İadesi</h2>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                mutation.mutate();
              }}
              className="mt-4 flex flex-col gap-3"
            >
              <label className="flex flex-col gap-1 text-sm">
                <span className="text-slate-700">Tutar ({currency})</span>
                <input
                  required
                  inputMode="decimal"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  className="rounded-md border border-slate-300 px-3 py-2 shadow-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500"
                />
              </label>

              <label className="flex flex-col gap-1 text-sm">
                <span className="text-slate-700">Ödeme Yöntemi</span>
                <select
                  value={method}
                  onChange={(e) => setMethod(e.target.value as PaymentMethodInput)}
                  className="rounded-md border border-slate-300 px-3 py-2 shadow-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500"
                >
                  {paymentMethodSchema.options.map((m) => (
                    <option key={m} value={m}>
                      {PAYMENT_METHOD_LABELS[m]}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex flex-col gap-1 text-sm">
                <span className="text-slate-700">Neden</span>
                <textarea
                  required
                  rows={3}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  className="rounded-md border border-slate-300 px-3 py-2 shadow-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500"
                />
              </label>

              {mutation.isError && (
                <p role="alert" className="text-sm text-red-600">
                  {getApiErrorMessage(mutation.error)}
                </p>
              )}

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
                >
                  Vazgeç
                </button>
                <button
                  type="submit"
                  disabled={mutation.isPending || reason.trim().length === 0}
                  className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {mutation.isPending ? 'İade Ediliyor…' : 'İade Et'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
