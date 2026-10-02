'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { loginTotpSchema, type LoginTotpInput } from '@alacak-takip/shared';
import { useMutation } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';

import { loginTotp } from '@/lib/auth-api';
import { describeApiError } from '@/lib/errors';
import { useAuthStore } from '@/store/auth.store';

type TotpFormProps = {
  mfaToken: string;
  onBack: () => void;
  onSuccess: () => void;
};

// loginTotpSchema, also straight from @alacak-takip/shared — mfaToken is
// the short-lived challenge from the first step, code is the 6-digit TOTP.
export function TotpForm({ mfaToken, onBack, onSuccess }: TotpFormProps) {
  const setSession = useAuthStore((s) => s.setSession);

  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<LoginTotpInput>({
    resolver: zodResolver(loginTotpSchema),
    defaultValues: { mfaToken, code: '' },
  });

  const mutation = useMutation({
    mutationFn: loginTotp,
    onSuccess: (data) => {
      setSession(data.user, data.accessToken);
      onSuccess();
    },
  });

  const onSubmit = handleSubmit((values) => {
    mutation.mutate(values);
  });

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-4">
      <input type="hidden" {...register('mfaToken')} />

      <div>
        <label htmlFor="code" className="block text-sm font-medium text-slate-700">
          Doğrulama kodu
        </label>
        <p className="mt-1 text-sm text-slate-500">Kimlik doğrulama uygulamanızdaki 6 haneli kodu girin.</p>
        <input
          id="code"
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          aria-invalid={errors.code ? 'true' : 'false'}
          className="mt-2 block w-full rounded-md border border-slate-300 px-3 py-2 text-center text-lg tracking-[0.5em] shadow-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500"
          {...register('code')}
        />
        {errors.code && (
          <p role="alert" className="mt-1 text-sm text-red-600">
            {errors.code.message}
          </p>
        )}
      </div>

      {mutation.isError && (
        <p role="alert" className="text-sm text-red-600">
          {describeApiError(mutation.error, { UNAUTHORIZED: 'Kod hatalı veya süresi dolmuş. Yeniden deneyin ya da tekrar giriş yapın.' })}
        </p>
      )}

      <button
        type="submit"
        disabled={mutation.isPending}
        className="w-full rounded-md bg-slate-900 px-4 py-2 text-white shadow-sm hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
      >
        {mutation.isPending ? 'Doğrulanıyor…' : 'Doğrula'}
      </button>

      <button type="button" onClick={onBack} className="w-full text-sm text-slate-500 hover:text-slate-700">
        Geri dön
      </button>
    </form>
  );
}
