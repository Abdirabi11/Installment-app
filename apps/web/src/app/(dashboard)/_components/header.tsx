'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { logout } from '@/lib/auth-api';
import type { AuthUser, Role } from '@/lib/auth-types';
import { disconnectSocket } from '@/lib/socket';
import { useAuthStore } from '@/store/auth.store';

import { NotificationBell } from './notification-bell';

const ROLE_LABELS: Record<Role, string> = {
  COLLECTION_AGENT: 'Tahsilat Uzmanı',
  BRANCH_MANAGER: 'Şube Müdürü',
  ACCOUNTING: 'Muhasebe',
  GENERAL_MANAGER: 'Genel Müdür',
  SYSTEM_ADMIN: 'Sistem Yöneticisi',
};

type HeaderProps = {
  user: AuthUser;
  onMenuClick: () => void;
};

export function Header({ user, onMenuClick }: HeaderProps) {
  const router = useRouter();
  const clearSession = useAuthStore((s) => s.clearSession);

  // onSettled, not onSuccess: the point of logging out is to end up
  // signed-out locally even if the revoke request itself never reaches the
  // server (offline, network blip) — there is no failure mode where staying
  // "logged in" client-side is the right outcome.
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: logout,
    onSettled: () => {
      disconnectSocket();
      // Drop every cached list and record: query keys do not carry the
      // user, so the next account signed in on this tab must not be shown
      // this one's data, not even for a moment.
      queryClient.cancelQueries();
      queryClient.clear();
      clearSession();
      router.replace('/login');
    },
  });

  return (
    <header className="flex items-center justify-between border-b border-slate-200 bg-white px-4 py-3 sm:px-6">
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={onMenuClick}
          className="rounded-md p-2 text-slate-600 hover:bg-slate-100 sm:hidden"
          aria-label="Menüyü aç"
        >
          <svg xmlns="http://www.w3.org/2000/svg" className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 12h16M4 18h16" />
          </svg>
        </button>
        <div>
          <p className="text-sm font-medium text-slate-900">{user.fullName}</p>
          <p className="text-xs text-slate-500">{ROLE_LABELS[user.role]}</p>
        </div>
      </div>

      <div className="flex items-center gap-2">
        <NotificationBell />
        <Link
          href="/change-password"
          className="rounded-md px-3 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-100"
        >
          Şifremi Değiştir
        </Link>
        <button
          type="button"
          onClick={() => mutation.mutate()}
          disabled={mutation.isPending}
          className="rounded-md px-3 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-60"
        >
          {mutation.isPending ? 'Çıkış yapılıyor…' : 'Çıkış Yap'}
        </button>
      </div>
    </header>
  );
}
