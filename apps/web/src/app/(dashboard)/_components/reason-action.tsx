'use client';

import { adminReasonSchema } from '@alacak-takip/shared';
import { useMutation } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';

import { describeApiError } from '@/lib/errors';
import { useIdempotencyKey } from '@/lib/idempotency';
import { withStepUp } from '@/lib/step-up';

type ReasonActionProps<T> = {
  label: string;
  title: string;
  description: ReactNode;
  confirmLabel: string;
  tone?: 'danger' | 'default';
  disabled?: boolean;
  disabledReason?: string;
  // Called with the stated reason and this action's Idempotency-Key.
  run: (reason: string, idempotencyKey: string) => Promise<T>;
  // Present for MANAGE_USER_SECURITY / step-up operations: a
  // STEP_UP_REQUIRED refusal prompts for a TOTP code and retries once.
  requestStepUp?: () => Promise<void>;
  onSuccess: (result: T) => void;
  errorMessages?: Readonly<Record<string, string>>;
  // Replaces the default trigger styling (e.g. a compact link-style button).
  triggerClassName?: string;
  // A stricter minimum than adminReasonSchema's, for endpoints that ask for
  // more (e.g. cancelling a file: 10 characters).
  minReasonLength?: number;
};

// Every admin write states why (adminReasonSchema — it becomes the audit
// row's note). One Idempotency-Key per intended action: kept across a
// failed attempt, a double-click and the step-up retry (the server releases
// the key on any non-2xx), renewed only after a success so the next,
// different action gets its own.
export function ReasonAction<T>({
  label,
  title,
  description,
  confirmLabel,
  tone = 'default',
  disabled = false,
  disabledReason,
  run,
  requestStepUp,
  onSuccess,
  errorMessages,
  triggerClassName,
  minReasonLength,
}: ReasonActionProps<T>) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const { key, renew } = useIdempotencyKey();

  const mutation = useMutation({
    mutationFn: (stated: string) => (requestStepUp ? withStepUp(() => run(stated, key), requestStepUp) : run(stated, key)),
    onSuccess: (result) => {
      renew();
      setOpen(false);
      setReason('');
      setTouched(false);
      onSuccess(result);
    },
  });

  const parsed = adminReasonSchema.safeParse({ reason });
  const longEnough = minReasonLength === undefined || reason.trim().length >= minReasonLength;
  const valid = parsed.success && longEnough;
  const reasonError = touched && !valid ? `Gerekçe en az ${minReasonLength ?? 3} karakter olmalıdır.` : null;

  const danger = tone === 'danger';
  const triggerClass = danger
    ? 'border-red-300 text-red-700 hover:bg-red-50'
    : 'border-slate-300 text-slate-700 hover:bg-slate-50';

  return (
    <>
      <button
        type="button"
        disabled={disabled}
        title={disabled ? disabledReason : undefined}
        onClick={() => {
          mutation.reset();
          setOpen(true);
        }}
        className={triggerClassName ?? `rounded-md border bg-white px-3 py-2 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50 ${triggerClass}`}
      >
        {label}
      </button>

      {open && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 p-4">
          <div role="dialog" aria-modal="true" aria-label={title} className="w-full max-w-md rounded-lg bg-white p-6 shadow-lg">
            <h2 className="text-lg font-semibold text-slate-900">{title}</h2>
            <div className="mt-1 text-sm text-slate-500">{description}</div>
            <form
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                setTouched(true);
                if (parsed.success && longEnough) mutation.mutate(parsed.data.reason);
              }}
              className="mt-4 flex flex-col gap-3"
            >
              <label className="flex flex-col gap-1 text-sm">
                <span className="text-slate-700">Gerekçe (denetim kaydına yazılır)</span>
                <textarea
                  rows={3}
                  autoFocus
                  value={reason}
                  maxLength={500}
                  onChange={(e) => setReason(e.target.value)}
                  onBlur={() => setTouched(true)}
                  aria-invalid={reasonError !== null}
                  className={`rounded-md border px-3 py-2 shadow-sm focus:outline-none focus:ring-1 ${
                    reasonError ? 'border-red-400 focus:ring-red-400' : 'border-slate-300 focus:border-slate-500 focus:ring-slate-500'
                  }`}
                />
                {reasonError && <span className="text-xs text-red-600">{reasonError}</span>}
              </label>

              {mutation.isError && (
                <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
                  {describeApiError(mutation.error, errorMessages)}
                </p>
              )}

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  disabled={mutation.isPending}
                  className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                >
                  Vazgeç
                </button>
                <button
                  type="submit"
                  disabled={mutation.isPending}
                  className={`rounded-md px-4 py-2 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-60 ${
                    danger ? 'bg-red-600 hover:bg-red-700' : 'bg-slate-900 hover:bg-slate-800'
                  }`}
                >
                  {mutation.isPending ? 'İşleniyor…' : confirmLabel}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
