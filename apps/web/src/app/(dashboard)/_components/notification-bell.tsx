'use client';

import type { StaffNotificationDto } from '@alacak-takip/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';

import { getApiErrorMessage } from '@/lib/errors';
import { listNotifications, markAllNotificationsRead, markNotificationRead, NOTIFICATIONS_QUERY_KEY } from '@/lib/notification-api';
import { useRealtimeNotifications } from '@/lib/socket';

const TIME_TR = new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Istanbul' });

// §39 the header bell: the signed-in user's own notifications (today: the
// 08:30 daily due reminder). New ones arrive over Socket.IO; a slow poll
// covers a socket that was down at 08:30.
export function NotificationBell() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  const query = useQuery({ queryKey: NOTIFICATIONS_QUERY_KEY, queryFn: listNotifications, refetchInterval: 5 * 60_000 });
  const refresh = useCallback(() => void queryClient.invalidateQueries({ queryKey: NOTIFICATIONS_QUERY_KEY }), [queryClient]);
  useRealtimeNotifications(refresh);

  const markRead = useMutation({ mutationFn: markNotificationRead, onSettled: refresh });
  const markAll = useMutation({ mutationFn: markAllNotificationsRead, onSettled: refresh });

  // Close on a click outside or Escape.
  useEffect(() => {
    if (!open) return;
    const onPointer = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const unread = query.data?.unreadCount ?? 0;
  const items = query.data?.items ?? [];

  const openNotification = (n: StaffNotificationDto) => {
    if (n.readAt === null) markRead.mutate(n.id);
    setOpen(false);
    router.push(n.link);
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="true"
        aria-expanded={open}
        aria-label={unread > 0 ? `Bildirimler, ${unread} okunmamış` : 'Bildirimler'}
        className="relative rounded-md p-2 text-slate-600 hover:bg-slate-100"
      >
        <svg xmlns="http://www.w3.org/2000/svg" className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M15 17h5l-1.4-1.4A2 2 0 0118 14.2V11a6 6 0 10-12 0v3.2a2 2 0 01-.6 1.4L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9"
          />
        </svg>
        {unread > 0 && (
          <span className="absolute -right-0.5 -top-0.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-red-600 px-1 text-[11px] font-semibold leading-none text-white">
            {unread > 9 ? '9+' : unread}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute right-0 z-30 mt-2 w-[min(22rem,calc(100vw-2rem))] overflow-hidden rounded-lg border border-slate-200 bg-white shadow-lg">
          <div className="flex items-center justify-between border-b border-slate-100 px-4 py-2.5">
            <p className="text-sm font-semibold text-slate-900">Bildirimler</p>
            {unread > 0 && (
              <button
                type="button"
                onClick={() => markAll.mutate()}
                disabled={markAll.isPending}
                className="text-xs font-medium text-slate-600 hover:text-slate-900 disabled:opacity-60"
              >
                Tümünü okundu işaretle
              </button>
            )}
          </div>

          {query.isPending && <p className="px-4 py-6 text-center text-sm text-slate-500">Yükleniyor…</p>}
          {query.isError && (
            <p role="alert" className="px-4 py-6 text-center text-sm text-red-600">
              {getApiErrorMessage(query.error, 'Bildirimler yüklenemedi.')}
            </p>
          )}
          {query.isSuccess && items.length === 0 && <p className="px-4 py-6 text-center text-sm text-slate-500">Bildirim yok.</p>}

          {items.length > 0 && (
            <ul className="max-h-96 divide-y divide-slate-100 overflow-y-auto">
              {items.map((n) => (
                <li key={n.id}>
                  <button
                    type="button"
                    onClick={() => openNotification(n)}
                    className={`flex w-full gap-3 px-4 py-3 text-left hover:bg-slate-50 ${n.readAt === null ? 'bg-sky-50/60' : ''}`}
                  >
                    <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${n.readAt === null ? 'bg-red-600' : 'bg-transparent'}`} aria-hidden="true" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-medium text-slate-900">
                        {n.title}
                        {'scope' in n.payload && n.payload.scope === 'BRANCH' && <span className="ml-1.5 text-xs font-normal text-slate-500">· Şube</span>}
                      </span>
                      <span className="mt-0.5 block whitespace-pre-line text-sm text-slate-600">{n.body}</span>
                      <span className="mt-1 block text-xs text-slate-400">{TIME_TR.format(new Date(n.createdAt))}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
