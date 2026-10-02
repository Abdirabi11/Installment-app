'use client';

import { updateUserSchema } from '@alacak-takip/shared';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';

import { DialogShell } from '../../../../_components/dialog-shell';
import { ADMIN_ERROR_MESSAGES } from '../../../_components/labels';
import { updateUser } from '@/lib/admin-api';
import type { AdminUser } from '@/lib/admin-types';
import { describeApiError } from '@/lib/errors';
import { useIdempotencyKey } from '@/lib/idempotency';

type Props = { user: AdminUser; onSuccess: (updated: AdminUser) => void };

// "İsmi Düzenle": the administrator corrects a user's name, with a stated
// reason that becomes the audit row's note (like every admin write). Same
// Idempotency-Key handling as ReasonAction: one key per intended change,
// kept across a failed attempt or a double-click, renewed after success.
export function EditNameAction({ user, onSuccess }: Props) {
  const [open, setOpen] = useState(false);
  const [fullName, setFullName] = useState(user.fullName);
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const { key, renew } = useIdempotencyKey();

  const parsed = updateUserSchema.safeParse({ fullName, reason });
  const unchanged = fullName.trim() === user.fullName;
  const nameError = touched && fullName.trim().length === 0 ? 'Ad soyad boş olamaz.' : null;
  const reasonError = touched && reason.trim().length < 3 ? 'Gerekçe en az 3 karakter olmalıdır.' : null;

  const mutation = useMutation({
    mutationFn: (input: { fullName: string; reason: string }) => updateUser(user.id, input, key),
    onSuccess: (updated) => {
      renew();
      setOpen(false);
      setReason('');
      setTouched(false);
      onSuccess(updated);
    },
  });

  const inputCls = (error: string | null): string =>
    `rounded-md border px-3 py-2 shadow-sm focus:outline-none focus:ring-1 ${
      error ? 'border-red-400 focus:ring-red-400' : 'border-slate-300 focus:border-slate-500 focus:ring-slate-500'
    }`;

  return (
    <>
      <button
        type="button"
        onClick={() => {
          mutation.reset();
          setFullName(user.fullName);
          setOpen(true);
        }}
        className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
      >
        İsmi Düzenle
      </button>

      {open && (
        <DialogShell title="Kullanıcının adını düzenle" subtitle={`${user.email} · değişiklik denetim kaydına yazılır.`}>
          <form
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              setTouched(true);
              if (parsed.success && !unchanged) mutation.mutate(parsed.data);
            }}
            className="flex flex-col gap-3"
          >
            <label className="flex flex-col gap-1 text-sm" htmlFor="edit-name-fullname">
              <span className="text-slate-700">Ad Soyad</span>
              <input
                id="edit-name-fullname"
                type="text"
                autoFocus
                value={fullName}
                maxLength={200}
                onChange={(e) => setFullName(e.target.value)}
                aria-invalid={nameError !== null}
                className={inputCls(nameError)}
              />
              {nameError && <span className="text-xs text-red-600">{nameError}</span>}
            </label>
            <label className="flex flex-col gap-1 text-sm" htmlFor="edit-name-reason">
              <span className="text-slate-700">Gerekçe (denetim kaydına yazılır)</span>
              <textarea
                id="edit-name-reason"
                rows={2}
                value={reason}
                maxLength={500}
                onChange={(e) => setReason(e.target.value)}
                onBlur={() => setTouched(true)}
                aria-invalid={reasonError !== null}
                className={inputCls(reasonError)}
              />
              {reasonError && <span className="text-xs text-red-600">{reasonError}</span>}
            </label>

            {mutation.isError && (
              <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
                {describeApiError(mutation.error, { ...ADMIN_ERROR_MESSAGES, NOT_FOUND: 'Kullanıcı bulunamadı.' })}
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
                disabled={mutation.isPending || unchanged}
                title={unchanged ? 'Ad değişmedi.' : undefined}
                className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {mutation.isPending ? 'Kaydediliyor…' : 'Kaydet'}
              </button>
            </div>
          </form>
        </DialogShell>
      )}
    </>
  );
}
