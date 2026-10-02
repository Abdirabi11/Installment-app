'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { loginSchema, type LoginInput } from '@alacak-takip/shared';
import { useMutation } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';

import { login } from '@/lib/auth-api';
import { isEnrollmentRequired, isMfaRequired } from '@/lib/auth-types';
import { describeApiError } from '@/lib/errors';
import { useAuthStore } from '@/store/auth.store';

type LoginFormProps = {
  onMfaRequired: (mfaToken: string) => void;
  onEnrollmentRequired: (enrollmentToken: string) => void;
  onLoginSuccess: () => void;
};

// loginSchema comes straight from @alacak-takip/shared — the same schema
// packages/api/src/handlers/auth.handlers.ts validates the request body
// against, so client and server can never disagree about what a valid
// login payload looks like.
export function LoginForm({ onMfaRequired, onEnrollmentRequired, onLoginSuccess }: LoginFormProps) {
  const setSession = useAuthStore((s) => s.setSession);

  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<LoginInput>({ resolver: zodResolver(loginSchema) });

  const mutation = useMutation({
    mutationFn: login,
    onSuccess: (data) => {
      if (isMfaRequired(data)) {
        onMfaRequired(data.mfaToken);
        return;
      }
      if (isEnrollmentRequired(data)) {
        onEnrollmentRequired(data.enrollmentToken);
        return;
      }
      setSession(data.user, data.accessToken);
      onLoginSuccess();
    },
  });

  const onSubmit = handleSubmit((values) => {
    mutation.mutate(values);
  });

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-4">
      <div>
        <label htmlFor="email" className="block text-sm font-medium text-slate-700">
          E-posta
        </label>
        <input
          id="email"
          type="email"
          autoComplete="username"
          aria-invalid={errors.email ? 'true' : 'false'}
          className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 shadow-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500"
          {...register('email')}
        />
        {errors.email && (
          <p role="alert" className="mt-1 text-sm text-red-600">
            {errors.email.message}
          </p>
        )}
      </div>

      <div>
        <label htmlFor="password" className="block text-sm font-medium text-slate-700">
          Şifre
        </label>
        <input
          id="password"
          type="password"
          autoComplete="current-password"
          aria-invalid={errors.password ? 'true' : 'false'}
          className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 shadow-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500"
          {...register('password')}
        />
        {errors.password && (
          <p role="alert" className="mt-1 text-sm text-red-600">
            {errors.password.message}
          </p>
        )}
      </div>

      {mutation.isError && (
        <p role="alert" className="text-sm text-red-600">
          {describeApiError(mutation.error, { UNAUTHORIZED: 'E-posta veya şifre hatalı.' })}
        </p>
      )}

      <button
        type="submit"
        disabled={mutation.isPending}
        className="w-full rounded-md bg-slate-900 px-4 py-2 text-white shadow-sm hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
      >
        {mutation.isPending ? 'Giriş yapılıyor…' : 'Giriş yap'}
      </button>
    </form>
  );
}
