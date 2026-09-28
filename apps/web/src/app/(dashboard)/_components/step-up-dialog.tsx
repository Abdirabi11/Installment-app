'use client';

import { useMutation } from '@tanstack/react-query';
import { useCallback, useRef, useState, type FormEvent, type ReactNode } from 'react';

import { stepUp } from '@/lib/auth-api';
import { getApiErrorMessage } from '@/lib/errors';
import { StepUpCancelledError } from '@/lib/step-up';

type PendingResolver = { resolve: () => void; reject: (reason: Error) => void };

// PERM+2FA operations (CANCEL_COLLECTION, ISSUE_REFUND, §13.2) fail with a
// STEP_UP_REQUIRED-coded 403 when the session's TOTP re-entry is missing or
// older than 5 minutes. This hook turns that into a modal that pauses the
// caller's mutation, collects a fresh code, and resolves — the caller then
// retries its own request with the same Idempotency-Key.
export function useStepUp(): { requestStepUp: () => Promise<void>; dialog: ReactNode } {
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState('');
  const resolverRef = useRef<PendingResolver | null>(null);

  const mutation = useMutation({
    mutationFn: stepUp,
    onSuccess: () => {
      setOpen(false);
      setCode('');
      resolverRef.current?.resolve();
      resolverRef.current = null;
    },
  });

  const requestStepUp = useCallback((): Promise<void> => {
    setOpen(true);
    mutation.reset();
    return new Promise<void>((resolve, reject) => {
      resolverRef.current = { resolve, reject };
    });
  }, [mutation]);

  const handleCancel = (): void => {
    setOpen(false);
    setCode('');
    resolverRef.current?.reject(new StepUpCancelledError());
    resolverRef.current = null;
  };

  const handleSubmit = (e: FormEvent): void => {
    e.preventDefault();
    mutation.mutate(code);
  };

  const dialog: ReactNode = open ? (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="w-full max-w-sm rounded-lg bg-white p-6 shadow-lg">
        <h2 className="text-lg font-semibold text-slate-900">Kimlik Doğrulama Gerekli</h2>
        <p className="mt-1 text-sm text-slate-500">
          Bu işlem için kimlik doğrulama uygulamanızdaki 6 haneli kodu tekrar girin.
        </p>
        <form onSubmit={handleSubmit} className="mt-4 flex flex-col gap-3">
          <input
            type="text"
            inputMode="numeric"
            maxLength={6}
            autoFocus
            value={code}
            onChange={(e) => setCode(e.target.value)}
            className="rounded-md border border-slate-300 px-3 py-2 text-center text-lg tracking-[0.5em] focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500"
          />
          {mutation.isError && (
            <p role="alert" className="text-sm text-red-600">
              {getApiErrorMessage(mutation.error)}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={handleCancel}
              className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              İptal
            </button>
            <button
              type="submit"
              disabled={mutation.isPending || code.length !== 6}
              className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {mutation.isPending ? 'Doğrulanıyor…' : 'Doğrula'}
            </button>
          </div>
        </form>
      </div>
    </div>
  ) : null;

  return { requestStepUp, dialog };
}
