'use client';

import { adminReasonSchema } from '@alacak-takip/shared';
import { useMutation } from '@tanstack/react-query';
import { useCallback, useRef, useState, type ReactNode } from 'react';

import { DialogShell } from './dialog-shell';

import { PasswordInput } from '@/app/_components/password-input';
import { describeApiError } from '@/lib/errors';
import { passwordConfirmationProblem, usePasswordConfirmationRequired } from '@/lib/password-confirmation';

type ConfirmActionDialogProps<T> = {
  title: string;
  // What is about to happen, in words the user can check before confirming.
  summary: ReactNode;
  confirmLabel?: string;
  tone?: 'danger' | 'default';
  // Present when the operation asks for a reason (it lands in the audit row).
  reason?: { minLength?: number };
  // A high-risk action: confirmed with the user's own current password when
  // the server has the check on (the safeguard that replaced 2FA).
  requirePassword: boolean;
  run: (input: { reason: string; confirmPassword: string | undefined }) => Promise<T>;
  onSuccess: (result: T) => void;
  onCancel: () => void;
  // Given: any error that is not about the password closes the dialog and
  // goes to the caller (useConfirmationStep), which shows it in its own
  // form. Omitted: the dialog shows it above its buttons.
  onError?: (error: unknown) => void;
  errorMessages?: Readonly<Record<string, string>>;
};

const fieldClass = (invalid: boolean): string =>
  `w-full rounded-md border px-3 py-2 shadow-sm focus:outline-none focus:ring-1 ${
    invalid ? 'border-red-400 focus:ring-red-400' : 'border-slate-300 focus:border-slate-500 focus:ring-slate-500'
  }`;

// The one confirmation dialog for high-risk actions: summary, the reason
// where the operation asks for one, the user's current password, Onayla /
// Vazgeç. A wrong password keeps the dialog open with "Şifre hatalı" — the
// reason typed so far is kept, only the password is cleared.
export function ConfirmActionDialog<T>({
  title,
  summary,
  confirmLabel = 'Onayla',
  tone = 'default',
  reason: reasonRule,
  requirePassword,
  run,
  onSuccess,
  onCancel,
  onError,
  errorMessages,
}: ConfirmActionDialogProps<T>) {
  const serverAsks = usePasswordConfirmationRequired();
  // The server said "required" although the session said the check is off
  // (the setting changed since sign-in): ask from now on.
  const [forcePassword, setForcePassword] = useState(false);
  const askPassword = requirePassword && (serverAsks || forcePassword);

  const [reason, setReason] = useState('');
  const [password, setPassword] = useState('');
  const [touched, setTouched] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  const mutation = useMutation({
    mutationFn: () => run({ reason: reason.trim(), confirmPassword: askPassword ? password : undefined }),
    onSuccess,
    onError: (error) => {
      const problem = passwordConfirmationProblem(error);
      if (problem === null) {
        onError?.(error);
        return;
      }
      setPassword('');
      if (problem.kind === 'wrong') setPasswordError('Şifre hatalı');
      if (problem.kind === 'required') {
        setForcePassword(true);
        setPasswordError('Bu işlem için mevcut şifrenizi girin.');
      }
      if (problem.kind === 'locked') setPasswordError(`Çok fazla hatalı deneme. ${problem.minutes} dakika sonra tekrar deneyin.`);
      passwordRef.current?.focus();
    },
  });

  const minLength = reasonRule?.minLength ?? 3;
  const reasonValid = reasonRule === undefined || (adminReasonSchema.safeParse({ reason }).success && reason.trim().length >= minLength);
  const reasonError = touched && !reasonValid ? `Gerekçe en az ${minLength} karakter olmalıdır.` : null;
  const passwordMissing = touched && askPassword && password.length === 0 ? 'Şifrenizi girin.' : null;
  const shownPasswordError = passwordError ?? passwordMissing;
  // Password problems are shown at the field; anything else above the buttons.
  const otherError =
    onError === undefined && mutation.isError && passwordConfirmationProblem(mutation.error) === null ? describeApiError(mutation.error, errorMessages) : null;

  return (
    <DialogShell title={title} subtitle={summary}>
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          setTouched(true);
          if (!reasonValid || (askPassword && password.length === 0)) return;
          setPasswordError(null);
          mutation.mutate();
        }}
        className="flex flex-col gap-3"
      >
        {reasonRule !== undefined && (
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
              className={fieldClass(reasonError !== null)}
            />
            {reasonError && <span className="text-xs text-red-600">{reasonError}</span>}
          </label>
        )}

        {askPassword && (
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-slate-700">Onaylamak için mevcut şifreniz</span>
            <PasswordInput
              ref={passwordRef}
              autoComplete="current-password"
              autoFocus={reasonRule === undefined}
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                setPasswordError(null);
              }}
              aria-invalid={shownPasswordError !== null}
              className={fieldClass(shownPasswordError !== null)}
            />
            {shownPasswordError && (
              <span role="alert" className="text-xs text-red-600">
                {shownPasswordError}
              </span>
            )}
          </label>
        )}

        {otherError && (
          <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
            {otherError}
          </p>
        )}

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            disabled={mutation.isPending}
            className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
          >
            Vazgeç
          </button>
          <button
            type="submit"
            disabled={mutation.isPending}
            className={`rounded-md px-4 py-2 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-60 ${
              tone === 'danger' ? 'bg-red-600 hover:bg-red-700' : 'bg-slate-900 hover:bg-slate-800'
            }`}
          >
            {mutation.isPending ? 'İşleniyor…' : confirmLabel}
          </button>
        </div>
      </form>
    </DialogShell>
  );
}

// Thrown into the caller when the user closes the confirmation with
// "Vazgeç": nothing was sent, so nothing is shown.
export class ConfirmationCancelledError extends Error {
  constructor() {
    super('Confirmation cancelled');
    this.name = 'ConfirmationCancelledError';
  }
}

export const isConfirmationCancelled = (error: unknown): boolean => error instanceof ConfirmationCancelledError;

type ConfirmationRequest = {
  title: string;
  summary: ReactNode;
  confirmLabel?: string;
  tone?: 'danger' | 'default';
  requirePassword: boolean;
  run: (confirmPassword: string | undefined) => Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
};

// For a dialog that already has its own form (and its own reason field):
// its submit awaits confirm(), which shows ConfirmActionDialog as the last
// step and runs the request from there. Resolves with the request's result;
// rejects with the request's error (anything but a password problem, which
// the dialog handles itself) or ConfirmationCancelledError. Render `dialog`.
export function useConfirmationStep(): {
  confirm: <T>(request: Omit<ConfirmationRequest, 'run' | 'resolve' | 'reject'> & { run: (confirmPassword: string | undefined) => Promise<T> }) => Promise<T>;
  dialog: ReactNode;
} {
  const [pending, setPending] = useState<ConfirmationRequest | null>(null);

  const confirm = useCallback(
    <T,>(request: Omit<ConfirmationRequest, 'run' | 'resolve' | 'reject'> & { run: (confirmPassword: string | undefined) => Promise<T> }): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        setPending({ ...request, resolve: resolve as (value: unknown) => void, reject });
      }),
    [],
  );

  const dialog =
    pending === null ? null : (
      <ConfirmActionDialog
        title={pending.title}
        summary={pending.summary}
        confirmLabel={pending.confirmLabel ?? 'Onayla'}
        tone={pending.tone ?? 'default'}
        requirePassword={pending.requirePassword}
        run={({ confirmPassword }) => pending.run(confirmPassword)}
        onSuccess={(result) => {
          setPending(null);
          pending.resolve(result);
        }}
        onError={(error) => {
          setPending(null);
          pending.reject(error);
        }}
        onCancel={() => {
          setPending(null);
          pending.reject(new ConfirmationCancelledError());
        }}
      />
    );

  return { confirm, dialog };
}
