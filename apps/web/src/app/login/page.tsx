'use client';

import { useRouter } from 'next/navigation';

import { LoginForm } from './_components/login-form';
import { homePathFor } from '@/lib/home-path';
import { useAuthStore } from '@/store/auth.store';

export default function LoginPage() {
  const router = useRouter();

  const handleAuthenticated = (): void => {
    const u = useAuthStore.getState().user;
    // §34 Sistem Yöneticisi: Kullanıcı, Rol, Yetki, Sistem ayarları — no financial dashboard.
    router.push(u?.mustChangePassword ? '/change-password' : homePathFor(u?.role));
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 px-4">
      <div className="w-full max-w-sm rounded-lg bg-white p-8 shadow">
        <h1 className="mb-6 text-center text-2xl font-semibold text-slate-900">TAKSİT TAKİP SİSTEMİ</h1>
        <LoginForm onLoginSuccess={handleAuthenticated} />
      </div>
    </main>
  );
}
