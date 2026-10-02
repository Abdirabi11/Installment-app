'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { EnrollForm } from './_components/enroll-form';
import { LoginForm } from './_components/login-form';
import { TotpForm } from './_components/totp-form';
import { useAuthStore } from '@/store/auth.store';

type Step = { kind: 'CREDENTIALS' } | { kind: 'TOTP'; mfaToken: string } | { kind: 'ENROLL'; enrollmentToken: string };

export default function LoginPage() {
  const router = useRouter();
  const [step, setStep] = useState<Step>({ kind: 'CREDENTIALS' });

  const handleAuthenticated = (): void => {
    router.push(useAuthStore.getState().user?.mustChangePassword ? '/change-password' : '/');
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 px-4">
      <div className="w-full max-w-sm rounded-lg bg-white p-8 shadow">
        <h1 className="mb-6 text-center text-2xl font-semibold text-slate-900">TAKSİT TAKİP SİSTEMİ</h1>

        {step.kind === 'CREDENTIALS' && (
          <LoginForm
            onMfaRequired={(mfaToken) => setStep({ kind: 'TOTP', mfaToken })}
            onEnrollmentRequired={(enrollmentToken) => setStep({ kind: 'ENROLL', enrollmentToken })}
            onLoginSuccess={handleAuthenticated}
          />
        )}
        {step.kind === 'TOTP' && (
          <TotpForm mfaToken={step.mfaToken} onBack={() => setStep({ kind: 'CREDENTIALS' })} onSuccess={handleAuthenticated} />
        )}
        {step.kind === 'ENROLL' && (
          <EnrollForm
            enrollmentToken={step.enrollmentToken}
            onBack={() => setStep({ kind: 'CREDENTIALS' })}
            onSuccess={handleAuthenticated}
          />
        )}
      </div>
    </main>
  );
}
