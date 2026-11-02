import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { io, type Socket } from 'socket.io-client';

import { API_BASE_URL } from './api-client';
import type { ExportReadyPayload } from './report-types';
import { useAuthStore } from '@/store/auth.store';

// §21 — "Socket.IO ... JWT-authenticated on connect." The server's
// io.use() middleware (realtime/socket.ts) reads this exact
// `socket.handshake.auth.token` field; there is no other way to
// authenticate a socket, sockets never carry the httpOnly refresh cookie.
let socket: Socket | null = null;

// Behind docker-compose.yml's Caddy, NEXT_PUBLIC_API_URL carries a path
// prefix (e.g. "https://example.com/api") that Caddy strips before
// forwarding to the api service — REST calls (api-client.ts's axios
// baseURL) go through that prefix correctly for free. Socket.IO does not:
// realtime/socket.ts's `new Server(httpServer, {...})` never sets a custom
// `path`, so it always listens at the fixed default `/socket.io/` off the
// api service's own root, with no `/api` in it at all. Deriving the
// connection origin and socket path from the same API_BASE_URL — instead
// of passing it to `io()` directly — is what lets one env var still work
// for both: locally (no path prefix) this reduces to the plain default
// `/socket.io/`; behind Caddy it becomes `/api/socket.io/`, which Caddy's
// `/api/*` route (Caddyfile) strips back down to `/socket.io/` before the
// api service ever sees it.
const apiUrl = new URL(API_BASE_URL);
const SOCKET_ORIGIN = apiUrl.origin;
const SOCKET_PATH = `${apiUrl.pathname.replace(/\/$/, '')}/socket.io/`.replace(/\/{2,}/g, '/');

// Lazily creates (or reuses) the one socket connection for the whole tab.
// Called with the current access token on every use rather than once at
// login, because the token rotates (15 min TTL, §6.1) and a stale one
// baked into a long-lived connection would eventually get the socket
// rejected with no way to recover short of a manual reconnect.
const getSocket = (accessToken: string): Socket => {
  if (socket && socket.auth && (socket.auth as { token?: string }).token === accessToken) {
    return socket;
  }
  if (socket) {
    socket.disconnect();
  }
  socket = io(SOCKET_ORIGIN, {
    path: SOCKET_PATH,
    auth: { token: accessToken },
    withCredentials: true,
  });
  return socket;
};

export const disconnectSocket = (): void => {
  socket?.disconnect();
  socket = null;
};

// Joins `branch:${branchId}` (§21's room list) and refetches the dashboard
// KPIs the moment the server says something in that branch changed —
// §16: "Dashboard aggregates cached in Redis, 60s TTL, invalidated on
// CollectionPosted." Socket.IO is what turns that 60s-stale cache into an
// immediate refetch instead of making every viewer wait it out.
//
// `activeFilterBranchId` is the Branch filter currently selected in the UI
// (only ACCOUNTING/GENERAL_MANAGER can set one — resolveBranchStaffScope
// forces everyone else to their own branch regardless). When it's set, that
// room is joined instead of the caller's own branch; when it changes or is
// cleared, the effect's cleanup leaves the previous room before the next
// run joins the new one, so a GM/accounting user watching one branch and
// then switching to another only ever gets invalidations for the branch
// they're actually looking at.
// enabled = false: no socket at all (the dashboard passes it for SYSTEM_ADMIN).
export const useRealtimeDashboard = (activeFilterBranchId?: string, enabled = true): void => {
  const queryClient = useQueryClient();
  const accessToken = useAuthStore((s) => s.accessToken);
  const ownBranchId = useAuthStore((s) => s.user?.branchId);
  const branchId = activeFilterBranchId ?? ownBranchId ?? undefined;

  useEffect(() => {
    // No socket at all for SYSTEM_ADMIN (no branchId, and no dashboard
    // access per §13.2 either), a GM/accounting user viewing "all
    // branches" with no branch of their own, or before the session is
    // fully restored.
    if (!enabled || !accessToken || !branchId) {
      return;
    }

    const sock = getSocket(accessToken);

    // Same trigger moves the Raporlar figures (['report', …]) — a collection
    // posted by someone else must not leave an open report stale.
    const handleInvalidate = (): void => {
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      void queryClient.invalidateQueries({ queryKey: ['report'] });
    };

    const join = (): void => {
      sock.emit('join:branch', branchId);
    };

    sock.on('connect', join);
    sock.on('dashboard:invalidate', handleInvalidate);
    if (sock.connected) {
      join();
    }

    return () => {
      sock.off('connect', join);
      sock.off('dashboard:invalidate', handleInvalidate);
      sock.emit('leave:branch', branchId);
    };
  }, [enabled, accessToken, branchId, queryClient]);
};

// Joins `file:${fileId}` (§21) and refetches the installment plan and
// account statement the moment a collection is posted or cancelled against
// this file — collection.service.ts commits, then events/fanout.ts emits
// 'collection:posted'/'collection:cancelled' to this exact room. Statement
// queries are invalidated by predicate (not a queryKey prefix) because this
// hook only knows fileId, not the customerId the statement query key also
// carries (statement-api.ts's getStatement) — matching on "fileId appears
// somewhere in this query's key" still reaches exactly the queries scoped
// to this file without needing that extra parameter threaded through.
export const useRealtimeFile = (fileId: string | undefined): void => {
  const queryClient = useQueryClient();
  const accessToken = useAuthStore((s) => s.accessToken);

  useEffect(() => {
    if (!accessToken || !fileId) {
      return;
    }

    const sock = getSocket(accessToken);

    const invalidate = (): void => {
      void queryClient.invalidateQueries({ queryKey: ['plan', fileId] });
      void queryClient.invalidateQueries({
        predicate: (query) => query.queryKey[0] === 'statement' && query.queryKey.includes(fileId),
      });
    };

    const join = (): void => {
      sock.emit('join:file', fileId);
    };

    // §23: a promise taken, edited or cancelled on this file.
    const invalidatePromises = (): void => {
      void queryClient.invalidateQueries({ queryKey: ['promises'] });
    };

    sock.on('connect', join);
    sock.on('collection:posted', invalidate);
    sock.on('collection:cancelled', invalidate);
    sock.on('promise:changed', invalidatePromises);
    if (sock.connected) {
      join();
    }

    return () => {
      sock.off('connect', join);
      sock.off('collection:posted', invalidate);
      sock.off('collection:cancelled', invalidate);
      sock.off('promise:changed', invalidatePromises);
      sock.emit('leave:file', fileId);
    };
  }, [accessToken, fileId, queryClient]);
};

// worker.ts's export Worker emits this to `user:${requestedById}` — every
// connection auto-joins its own user room on connect (realtime/socket.ts),
// so unlike branch/file there's nothing to join here at all, just a
// listener on the one shared socket.
export const useExportReadyNotifications = (onReady: (payload: ExportReadyPayload) => void): void => {
  const accessToken = useAuthStore((s) => s.accessToken);

  useEffect(() => {
    if (!accessToken) {
      return;
    }

    const sock = getSocket(accessToken);
    const handleReady = (payload: ExportReadyPayload): void => onReady(payload);

    sock.on('export:ready', handleReady);
    return () => {
      sock.off('export:ready', handleReady);
    };
  }, [accessToken, onReady]);
};

// §39 — the 10:00 daily due reminder (worker.ts → staffNotification.service)
// arrives on `user:${id}` as notification:new. Like export:ready there is no
// room to join (every connection is in its own user room); the bell just
// refetches its list so the badge and dropdown show the new row at once.
export const useRealtimeNotifications = (onNew: () => void): void => {
  const accessToken = useAuthStore((s) => s.accessToken);

  useEffect(() => {
    if (!accessToken) {
      return;
    }
    const sock = getSocket(accessToken);
    sock.on('notification:new', onNew);
    return () => {
      sock.off('notification:new', onNew);
    };
  }, [accessToken, onNew]);
};
