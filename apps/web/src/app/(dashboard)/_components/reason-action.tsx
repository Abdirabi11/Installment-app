'use client';

import { useState, type ReactNode } from 'react';

import { ConfirmActionDialog } from './confirm-action-dialog';

import { useIdempotencyKey } from '@/lib/idempotency';

type ReasonActionProps<T> = {
  label: string;
  title: string;
  description: ReactNode;
  confirmLabel: string;
  tone?: 'danger' | 'default';
  disabled?: boolean;
  disabledReason?: string;
  // Called with the stated reason, this action's Idempotency-Key and — for
  // a high-risk action (requirePassword) with the check on — the user's
  // current password.
  run: (reason: string, idempotencyKey: string, confirmPassword?: string) => Promise<T>;
  onSuccess: (result: T) => void;
  errorMessages?: Readonly<Record<string, string>>;
  // Replaces the default trigger styling (e.g. a compact link-style button).
  triggerClassName?: string;
  // A stricter minimum than adminReasonSchema's, for endpoints that ask for
  // more (e.g. cancelling a file: 10 characters).
  minReasonLength?: number;
  // High-risk action: also confirmed with the user's own current password
  // (ConfirmActionDialog) — the safeguard that replaced 2FA.
  requirePassword?: boolean;
};

// Every admin write states why (adminReasonSchema — it becomes the audit
// row's note). One Idempotency-Key per intended action: kept across a
// failed attempt and a double-click (the server releases the key on any
// non-2xx), renewed only after a success so the next,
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
  onSuccess,
  errorMessages,
  triggerClassName,
  minReasonLength,
  requirePassword = false,
}: ReasonActionProps<T>) {
  const [open, setOpen] = useState(false);
  const { key, renew } = useIdempotencyKey();

  const triggerClass =
    tone === 'danger' ? 'border-red-300 text-red-700 hover:bg-red-50' : 'border-slate-300 text-slate-700 hover:bg-slate-50';

  return (
    <>
      <button
        type="button"
        disabled={disabled}
        title={disabled ? disabledReason : undefined}
        onClick={() => setOpen(true)}
        className={triggerClassName ?? `rounded-md border bg-white px-3 py-2 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50 ${triggerClass}`}
      >
        {label}
      </button>

      {open && (
        <ConfirmActionDialog
          title={title}
          summary={description}
          confirmLabel={confirmLabel}
          tone={tone}
          reason={minReasonLength !== undefined ? { minLength: minReasonLength } : {}}
          requirePassword={requirePassword}
          run={({ reason, confirmPassword }) => run(reason, key, confirmPassword)}
          onSuccess={(result) => {
            renew();
            setOpen(false);
            onSuccess(result);
          }}
          onCancel={() => setOpen(false)}
          {...(errorMessages !== undefined ? { errorMessages } : {})}
        />
      )}
    </>
  );
}
