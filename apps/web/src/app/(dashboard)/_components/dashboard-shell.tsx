'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';

import { restoreSession } from '@/lib/api-client';
import { useAuthStore } from '@/store/auth.store';

import { useTrackInAppNavigation } from './back-button';
import { Header } from './header';
import { Sidebar } from './sidebar';











const FullScreenLoading = () => (
  <div className="flex min-h-screen items-center justify-center bg-slate-50">
    <p className="text-sm text-slate-500">Yükleniyor…</p>
  </div>
);

export function DashboardShell({ children }: { children: ReactNode }) {
  const router = useRouter();
  const user = useAuthStore((s) => s.user);
  const [checking, setChecking] = useState(() => !useAuthStore.getState().accessToken);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  useTrackInAppNavigation();

  useEffect(() => {
    if (useAuthStore.getState().accessToken) {
      setChecking(false);
      return;
    }
    let cancelled = false;
    void restoreSession().then((ok) => {
      if (cancelled) return;
      if (!ok) {
        router.replace('/login');
        return;
      }
      setChecking(false);
    });
    return () => {
      cancelled = true;
    };
    
    
    
    
  }, []);

  
  
  useEffect(() => {
    if (!checking && !user) {
      router.replace('/login');
    }
  }, [checking, user, router]);

  
  useEffect(() => {
    if (!checking && user?.mustChangePassword) {
      router.replace('/change-password');
    }
  }, [checking, user, router]);

  if (checking || !user || user.mustChangePassword) {
    return <FullScreenLoading />;
  }

  return (
    <div className="flex min-h-screen bg-slate-50">
      <Sidebar role={user.role} open={mobileNavOpen} onClose={() => setMobileNavOpen(false)} />
      <div className="flex min-w-0 flex-1 flex-col">
        <Header user={user} onMenuClick={() => setMobileNavOpen(true)} />
        <main className="flex-1 overflow-y-auto p-4 sm:p-6">{children}</main>
      </div>
    </div>
  );
}
