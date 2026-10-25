import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { io, type Socket } from 'socket.io-client';

import { API_BASE_URL } from './api-client';
import type { ExportReadyPayload } from './report-types';
import { useAuthStore } from '@/store/auth.store';





let socket: Socket | null = null;














const apiUrl = new URL(API_BASE_URL);
const SOCKET_ORIGIN = apiUrl.origin;
const SOCKET_PATH = `${apiUrl.pathname.replace(/\/$/, '')}/socket.io/`.replace(/\/{2,}/g, '/');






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















export const useRealtimeDashboard = (activeFilterBranchId?: string): void => {
  const queryClient = useQueryClient();
  const accessToken = useAuthStore((s) => s.accessToken);
  const ownBranchId = useAuthStore((s) => s.user?.branchId);
  const branchId = activeFilterBranchId ?? ownBranchId ?? undefined;

  useEffect(() => {
    
    
    
    
    if (!accessToken || !branchId) {
      return;
    }

    const sock = getSocket(accessToken);

    
    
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
  }, [accessToken, branchId, queryClient]);
};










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

    sock.on('connect', join);
    sock.on('collection:posted', invalidate);
    sock.on('collection:cancelled', invalidate);
    if (sock.connected) {
      join();
    }

    return () => {
      sock.off('connect', join);
      sock.off('collection:posted', invalidate);
      sock.off('collection:cancelled', invalidate);
      sock.emit('leave:file', fileId);
    };
  }, [accessToken, fileId, queryClient]);
};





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
