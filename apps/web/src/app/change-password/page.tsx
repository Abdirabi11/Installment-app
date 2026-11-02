'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { changePasswordSchema } from '@alacak-takip/shared';
import { useMutation } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';

import { PasswordInput } from '@/app/_components/password-input';
import { restoreSession } from '@/lib/api-client';
import { changePassword } from '@/lib/auth-api';
import { getApiErrorMessage } from '@/lib/errors';
import { homePathFor } from '@/lib/home-path';
import { useAuthStore } from '@/store/auth.store';

// changePasswordSchema (shared) plus a client-only "type it twice" check.
const formSchema = changePasswordSchema.and(z.object({ confirmPassword: z.string() })).refine(
  (v) => v.newPassword === v.confirmPassword,
  { message: 'Şifreler eşleşmiyor', path: ['confirmPassword'] },
);
type FormValues = z.infer<typeof formSchema>;

// Outside the (dashboard) shell on purpose: an account on a temporary
// password is refused by every other route, so this page restores the
// session itself rather than through the shell.
export default function ChangePasswordPage() {
  const router = useRouter();
  const user = useAuthStore((s) => s.user);
  const [checking, setChecking] = useState(() => !useAuthStore.getState().accessToken);

  useEffect(() => {
    if (!checking) return;
    void restoreSession().then((ok) => {
      if (!ok) {
        router.replace('/login');
        return;
      }
      setChecking(false);
    });
    // Runs once on mount, like the dashboard shell's session restore.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<FormValues>({ resolver: zodResolver(formSchema) });

  const mutation = useMutation({
    mutationFn: (values: FormValues) =>
      changePassword({ currentPassword: values.currentPassword, newPassword: values.newPassword }),
    onSuccess: () => {
      const { user: current, accessToken } = useAuthStore.getState();
      if (current && accessToken) {
        useAuthStore.getState().setSession({ ...current, mustChangePassword: false }, accessToken);
      }
      router.replace(homePathFor(current?.role));
    },
  });

  if (checking || !user) {
    return null;
  }

  const field = (name: keyof FormValues, label: string, autoComplete: string) => (
    <div>
      <label htmlFor={name} className="block text-sm font-medium text-slate-700">
        {label}
      </label>
      <PasswordInput
        id={name}
        autoComplete={autoComplete}
        aria-invalid={errors[name] ? 'true' : 'false'}
        className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 shadow-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500"
        {...register(name)}
      />
      {errors[name] && (
        <p role="alert" className="mt-1 text-sm text-red-600">
          {errors[name]?.message}
        </p>
      )}
    </div>
  );

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 px-4">
      <form
        onSubmit={handleSubmit((values) => mutation.mutate(values))}
        noValidate
        className="w-full max-w-sm space-y-4 rounded-lg bg-white p-8 shadow"
      >
        <h1 className="text-xl font-semibold text-slate-900">Şifre değiştir</h1>
        {user.mustChangePassword && (
          <p className="text-sm text-slate-600">
            Hesabınız yönetici tarafından verilen geçici bir şifreyle açıldı. Devam etmeden önce kendi şifrenizi belirleyin.
          </p>
        )}
        {field('currentPassword', 'Mevcut şifre', 'current-password')}
        {field('newPassword', 'Yeni şifre (en az 12 karakter)', 'new-password')}
        {field('confirmPassword', 'Yeni şifre (tekrar)', 'new-password')}
        {mutation.isError && (
          <p role="alert" className="text-sm text-red-600">
            {getApiErrorMessage(mutation.error)}
          </p>
        )}
        <button
          type="submit"
          disabled={mutation.isPending}
          className="w-full rounded-md bg-slate-900 px-4 py-2 text-white shadow-sm hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {mutation.isPending ? 'Kaydediliyor…' : 'Şifreyi değiştir'}
        </button>
          {!user.mustChangePassword && (
          <button
            type="button"
            onClick={() => router.back()}
            className="w-full rounded-md px-4 py-2 text-sm text-slate-600 hover:bg-slate-100"
          >
            Vazgeç
          </button>
        )}
      </form>
    </main>
  );
}
