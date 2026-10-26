'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';

import { restoreSession } from '@/lib/api-client';
import { useAuthStore } from '@/store/auth.store';

import { useTrackInAppNavigation } from './back-button';
import { Header } from './header';
import { Sidebar } from './sidebar';

// Why this is a client-side guard and not middleware.ts: the refresh
// cookie (packages/api/src/handlers/auth.handlers.ts's REFRESH_COOKIE_NAME)
// is httpOnly *and* scoped to Path=/auth on the API's own origin. A
// page navigation to this app's own routes (e.g. GET /) never has a URL
// under /auth, so the browser never attaches that cookie to it — Next's
// edge middleware, which only ever sees requests to this app's own paths,
// has no way to observe whether the cookie exists. The only place that can
// actually test it is a real request to the API, which is exactly what
// restoreSession() (a POST to /auth/refresh) does below, client-side, on
// mount.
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
    // Deliberately empty deps: this check runs exactly once per mount of
    // the authenticated shell. A token that expires mid-visit is instead
    // caught by api-client.ts's own 401 → refresh → retry interceptor.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The session ended mid-visit (signed out elsewhere, refresh rejected):
  // back to the login page instead of an endless loading screen.
  useEffect(() => {
    if (!checking && !user) {
      router.replace('/login');
    }
  }, [checking, user, router]);

  // A temporary password must be replaced before anything else.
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
