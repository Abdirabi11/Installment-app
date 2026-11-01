'use client';

import { adminReasonSchema } from '@alacak-takip/shared';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';

import { DialogShell } from '../../../../_components/dialog-shell';
import { isConfirmationCancelled, useConfirmationStep } from '../../../../_components/confirm-action-dialog';
import { ADMIN_ERROR_MESSAGES } from '../../../_components/labels';
import { OneTimeSecret } from '../../../_components/one-time-secret';
import { resetPassword } from '@/lib/admin-api';
import type { AdminUser, ResetPasswordResult } from '@/lib/admin-types';
import { describeApiError } from '@/lib/errors';
import { useIdempotencyKey } from '@/lib/idempotency';

type Props = {
  user: AdminUser;
  disabled: boolean;
  disabledReason?: string;
  onDone: (result: ResetPasswordResult) => void;
};

// "Şifreyi Sıfırla": for a staff member locked out of their account
// (MANAGE_USER_SECURITY). The server issues a new
// temporary password, ends every session and clears the login lock; the
// password is shown here once (OneTimeSecret) for the administrator to
// hand over in person, and dropped with the mutation when the dialog closes.
export function ResetPasswordAction({ user, disabled, disabledReason, onDone }: Props) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const { key, renew } = useIdempotencyKey();
  // High-risk admin action: the last step asks for the admin's own password.
  const { confirm, dialog: confirmationDialog } = useConfirmationStep();

  const parsed = adminReasonSchema.safeParse({ reason });
  const reasonError = touched && !parsed.success ? 'Gerekçe en az 3 karakter olmalıdır.' : null;

  const mutation = useMutation({
    mutationFn: (stated: string) =>
      confirm({
        title: 'Şifre sıfırlamayı onayla',
        summary: `${user.fullName} için yeni geçici şifre üretilecek ve tüm oturumları kapatılacak.`,
        tone: 'danger',
        requirePassword: true,
        run: (confirmPassword) => resetPassword(user.id, stated, key, confirmPassword),
      }),
    onSuccess: () => renew(),
  });

  const close = (): void => {
    const result = mutation.data;
    setOpen(false);
    setReason('');
    setTouched(false);
    mutation.reset(); // the temporary password leaves memory with the mutation
    if (result) onDone(result);
  };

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
        className="rounded-md border border-red-300 bg-white px-3 py-2 text-sm font-medium text-red-700 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50"
      >
        Şifreyi Sıfırla
      </button>

      {open && (
        <DialogShell title="Şifreyi sıfırla" subtitle={`${user.fullName} · ${user.email}`}>
          {mutation.isSuccess ? (
            <OneTimeSecret title="Yeni geçici şifre oluşturuldu" label="Geçici şifre" value={mutation.data.temporaryPassword} onDone={close}>
              <p>
                Şifreyi <strong>{user.email}</strong> kullanıcısına güvenli bir kanaldan (yüz yüze veya telefonla — e-posta veya mesajla değil)
                iletin. {mutation.data.sessionsRevoked} oturum kapatıldı; kullanıcı ilk girişte şifresini değiştirmek zorundadır.
                {!user.isActive && ' Hesap pasif: giriş yapabilmesi için önce yeniden etkinleştirin.'}
              </p>
            </OneTimeSecret>
          ) : (
            <form
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                setTouched(true);
                if (parsed.success) mutation.mutate(parsed.data.reason);
              }}
              className="flex flex-col gap-3"
            >
              <div className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
                <p>Yeni bir geçici şifre oluşturulur ve yalnızca bir kez gösterilir. Kullanıcının tüm oturumları kapatılır ve giriş kilidi kaldırılır.</p>
              </div>
              <label className="flex flex-col gap-1 text-sm" htmlFor="reset-password-reason">
                <span className="text-slate-700">Gerekçe (denetim kaydına yazılır)</span>
                <textarea
                  id="reset-password-reason"
                  rows={2}
                  autoFocus
                  value={reason}
                  maxLength={500}
                  onChange={(e) => setReason(e.target.value)}
                  onBlur={() => setTouched(true)}
                  aria-invalid={reasonError !== null}
                  placeholder="ör. Şifresini unuttu, kimliği yüz yüze doğrulandı"
                  className={`rounded-md border px-3 py-2 shadow-sm focus:outline-none focus:ring-1 ${
                    reasonError ? 'border-red-400 focus:ring-red-400' : 'border-slate-300 focus:border-slate-500 focus:ring-slate-500'
                  }`}
                />
                {reasonError && <span className="text-xs text-red-600">{reasonError}</span>}
              </label>

              {mutation.isError && !isConfirmationCancelled(mutation.error) && (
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
                  disabled={mutation.isPending}
                  className="rounded-md bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-60"
                >
                  {mutation.isPending ? 'Sıfırlanıyor…' : 'Şifreyi Sıfırla'}
                </button>
              </div>
            </form>
          )}
          {confirmationDialog}
        </DialogShell>
      )}
    </>
  );
}
