'use client';

import type { ReactNode } from 'react';

import { useAuthStore } from '@/store/auth.store';

// UX gate only: a non-admin never renders the page, so its queries never
// run. rbacMiddleware is the actual boundary on every /admin route.
export function AdminOnly({ children }: { children: ReactNode }) {
  const role = useAuthStore((s) => s.user?.role);
  if (role !== 'SYSTEM_ADMIN') {
    return (
      <div className="rounded-lg border border-red-200 bg-red-50 p-6 text-center">
        <p className="text-lg font-semibold text-red-800">403 — Erişim Reddedildi</p>
        <p className="mt-1 text-sm text-red-700">Bu sayfayı yalnızca Sistem Yöneticileri görüntüleyebilir.</p>
      </div>
    );
  }
  return <>{children}</>;
}

export const useIsAdmin = (): boolean => useAuthStore((s) => s.user?.role) === 'SYSTEM_ADMIN';
