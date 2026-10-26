'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { loginEnrollVerifySchema, type LoginEnrollVerifyInput } from '@alacak-takip/shared';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { useForm } from 'react-hook-form';

import { loginEnrollStart, loginEnrollVerify } from '@/lib/auth-api';
import type { EnrollmentCompleteResponse } from '@/lib/auth-types';
import { describeApiError } from '@/lib/errors';
import { useAuthStore } from '@/store/auth.store';

type EnrollFormProps = {
  enrollmentToken: string;
  onBack: () => void;
  onSuccess: () => void;
};

// §6.1 forced enrollment for ACCOUNTING / GENERAL_MANAGER / SYSTEM_ADMIN.
// Three screens: set up the authenticator, confirm a code, save the
// recovery codes. The session is only stored after the user confirms the
// codes are saved — they are never shown again.
export function EnrollForm({ enrollmentToken, onBack, onSuccess }: EnrollFormProps) {
  const setSession = useAuthStore((s) => s.setSession);
  const [completed, setCompleted] = useState<EnrollmentCompleteResponse | null>(null);

  // Explicit button, not an on-mount effect: every start call generates a
  // new secret, and a double-run effect would show one the server already
  // replaced.
  const start = useMutation({ mutationFn: () => loginEnrollStart(enrollmentToken) });

  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<LoginEnrollVerifyInput>({
    resolver: zodResolver(loginEnrollVerifySchema),
    defaultValues: { enrollmentToken, code: '' },
  });

  const verify = useMutation({ mutationFn: loginEnrollVerify, onSuccess: setCompleted });

  if (completed) {
    return (
      <div className="space-y-4">
        <h2 className="text-lg font-semibold text-slate-900">Kurtarma kodlarınız</h2>
        <p className="text-sm text-slate-600">
          Kimlik doğrulama uygulamanıza erişemezseniz bu kodlardan biriyle giriş yapabilirsiniz. Her kod yalnızca bir kez
          kullanılabilir. <strong>Bu kodlar bir daha gösterilmeyecek</strong> — güvenli bir yere kaydedin.
        </p>
        <ul className="grid grid-cols-2 gap-2 rounded-md bg-slate-100 p-3 font-mono text-sm">
          {completed.recoveryCodes.map((code) => (
            <li key={code}>{code}</li>
          ))}
        </ul>
        <button
          type="button"
          onClick={() => {
            setSession(completed.user, completed.accessToken);
            onSuccess();
          }}
          className="w-full rounded-md bg-slate-900 px-4 py-2 text-white shadow-sm hover:bg-slate-800"
        >
          Kodları kaydettim, devam et
        </button>
      </div>
    );
  }

  if (!start.data) {
    return (
      <div className="space-y-4">
        <h2 className="text-lg font-semibold text-slate-900">İki adımlı doğrulama gerekli</h2>
        <p className="text-sm text-slate-600">
          Rolünüz için iki adımlı doğrulama zorunludur. Devam etmek için bir kimlik doğrulama uygulaması (Google
          Authenticator, Microsoft Authenticator vb.) kurun.
        </p>
        {start.isError && (
          <p role="alert" className="text-sm text-red-600">
            {describeApiError(start.error, { UNAUTHORIZED: 'Kurulum süresi doldu. Lütfen yeniden giriş yapın.' })}
          </p>
        )}
        <button
          type="button"
          onClick={() => start.mutate()}
          disabled={start.isPending}
          className="w-full rounded-md bg-slate-900 px-4 py-2 text-white shadow-sm hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {start.isPending ? 'Hazırlanıyor…' : 'Kuruluma başla'}
        </button>
        <button type="button" onClick={onBack} className="w-full text-sm text-slate-500 hover:text-slate-700">
          Geri dön
        </button>
      </div>
    );
  }

  const groupedSecret = start.data.secret.match(/.{1,4}/g)?.join(' ') ?? start.data.secret;

  return (
    <form onSubmit={handleSubmit((values) => verify.mutate(values))} noValidate className="space-y-4">
      <input type="hidden" {...register('enrollmentToken')} />

      <div className="space-y-2">
        <h2 className="text-lg font-semibold text-slate-900">Uygulamanıza ekleyin</h2>
        <p className="text-sm text-slate-600">Kimlik doğrulama uygulamanızda bu anahtarı elle girin:</p>
        <p className="select-all break-all rounded-md bg-slate-100 p-3 text-center font-mono text-sm">{groupedSecret}</p>
        <p className="text-sm text-slate-600">
          Telefonunuzdaysanız{' '}
          <a href={start.data.otpauthUrl} className="font-medium text-slate-900 underline">
            doğrudan uygulamada açın
          </a>
          .
        </p>
      </div>

      <div>
        <label htmlFor="code" className="block text-sm font-medium text-slate-700">
          Uygulamadaki 6 haneli kod
        </label>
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

      {verify.isError && (
        <p role="alert" className="text-sm text-red-600">
          {describeApiError(verify.error, { UNAUTHORIZED: 'Kod hatalı veya kurulum süresi dolmuş. Yeniden deneyin.' })}
        </p>
      )}

      <button
        type="submit"
        disabled={verify.isPending}
        className="w-full rounded-md bg-slate-900 px-4 py-2 text-white shadow-sm hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
      >
        {verify.isPending ? 'Doğrulanıyor…' : 'Doğrula ve etkinleştir'}
      </button>

      <button type="button" onClick={onBack} className="w-full text-sm text-slate-500 hover:text-slate-700">
        Geri dön
      </button>
    </form>
  );
}
