'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { cancelCollection } from '@/lib/collection-api';
import { getApiErrorMessage } from '@/lib/errors';
import { newIdempotencyKey } from '@/lib/idempotency';
import { isStepUpRequiredError } from '@/lib/step-up';

type CancelCollectionButtonProps = {
  collectionId: string;
  fileId: string;
  requestStepUp: () => Promise<void>;
};

// PERM+2FA (CANCEL_COLLECTION, §13.2) — the confirmation dialog captures
// `reason` (cancelCollectionSchema requires it) before anything is sent.
// A fresh Idempotency-Key is generated per dialog open, not once at module
// load, since each open is a new user-intended cancellation attempt
// (INV-13) — the same key is reused if step-up interrupts and retries it.
export function CancelCollectionButton({ collectionId, fileId, requestStepUp }: CancelCollectionButtonProps) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [idempotencyKey, setIdempotencyKey] = useState('');

  const mutation = useMutation({
    mutationFn: async (): Promise<void> => {
      const attempt = () => cancelCollection(collectionId, reason, idempotencyKey);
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
      setReason('');
      void queryClient.invalidateQueries({ queryKey: ['plan', fileId] });
      void queryClient.invalidateQueries({
        predicate: (query) => query.queryKey[0] === 'statement' && query.queryKey.includes(fileId),
      });
    },
  });

  const openDialog = (): void => {
    setIdempotencyKey(newIdempotencyKey());
    setReason('');
    mutation.reset();
    setOpen(true);
  };

  return (
    <>
      <button type="button" onClick={openDialog} className="text-sm font-medium text-red-600 underline-offset-2 hover:underline">
        Tahsilatı İptal Et
      </button>

      {open && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-md rounded-lg bg-white p-6 shadow-lg">
            <h2 className="text-lg font-semibold text-slate-900">Tahsilatı İptal Et</h2>
            <p className="mt-1 text-sm text-slate-500">
              Bu işlem geri alınamaz; tahsilat ters kayıt (reversal) ile iptal edilecek.
            </p>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                mutation.mutate();
              }}
              className="mt-4 flex flex-col gap-3"
            >
              <label className="flex flex-col gap-1 text-sm">
                <span className="text-slate-700">İptal Nedeni</span>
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
                  className="rounded-md bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {mutation.isPending ? 'İptal Ediliyor…' : 'Tahsilatı İptal Et'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
