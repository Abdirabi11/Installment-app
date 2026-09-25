import axios, { type AxiosError, type InternalAxiosRequestConfig } from 'axios';

import { useAuthStore } from '@/store/auth.store';

import type { AuthSuccessResponse } from './auth-types';

export const API_BASE_URL = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3000';

// withCredentials: true is what makes the browser send/receive the
// httpOnly refresh_token cookie (§6.1) on every request to the API's
// origin — it is never readable from JS, only carried by the browser.
export const apiClient = axios.create({
  baseURL: API_BASE_URL,
  withCredentials: true,
});

// Attaches the in-memory access token to every outgoing request. Reads the
// store via getState() rather than a React hook — this file is a plain
// module, not a component.
apiClient.interceptors.request.use((config) => {
  const { accessToken } = useAuthStore.getState();
  if (accessToken) {
    config.headers.set('Authorization', `Bearer ${accessToken}`);
  }
  return config;
});

type RetryableRequestConfig = InternalAxiosRequestConfig & { _retry?: boolean };

// A plain axios call (not apiClient) so the refresh request never runs
// through these same interceptors — it would otherwise attach a stale/
// expired Authorization header and, on failure, recurse into its own 401
// handling.
const refreshAccessToken = async (): Promise<string> => {
  const response = await axios.post<AuthSuccessResponse>(`${API_BASE_URL}/auth/refresh`, undefined, {
    withCredentials: true,
  });
  useAuthStore.getState().setSession(response.data.user, response.data.accessToken);
  return response.data.accessToken;
};

// The access token lives in memory only (§6.1), so it is gone after any
// full page load/refresh. The authenticated shell (app/(dashboard)/
// _components/dashboard-shell.tsx) calls this once on mount to silently
// trade the still-valid httpOnly refresh cookie for a new access token
// before rendering protected content — this is what a client-side auth
// guard runs instead of the edge middleware.ts this app cannot use (see
// that component for why).
export const restoreSession = async (): Promise<boolean> => {
  try {
    await refreshAccessToken();
    return true;
  } catch {
    useAuthStore.getState().clearSession();
    return false;
  }
};

// Concurrent 401s (e.g. a page that fires several requests at once after
// the access token expired) must trigger exactly one /auth/refresh call,
// not one per failed request — every caller awaits the same in-flight
// promise instead of racing to refresh.
let refreshInFlight: Promise<string> | null = null;

apiClient.interceptors.response.use(
  (response) => response,
  async (error: AxiosError) => {
    const originalRequest = error.config as RetryableRequestConfig | undefined;
    const status = error.response?.status;
    const isRefreshCall = originalRequest?.url?.includes('/auth/refresh') ?? false;

    // §6.1: a mandatory-MFA role holding a session that never passed 2FA
    // (e.g. signed in before enforcement) gets 403 MFA_REQUIRED on every
    // request. Refreshing can't fix that — only signing in again, which now
    // routes through TOTP or enrollment — so treat it like a dead session.
    const errorCode = (error.response?.data as { error?: { code?: string } } | undefined)?.error?.code;
    if (status === 403 && errorCode === 'MFA_REQUIRED') {
      useAuthStore.getState().clearSession();
      return Promise.reject(error);
    }
    // An account on a temporary password can do nothing but change it.
    if (status === 403 && errorCode === 'PASSWORD_CHANGE_REQUIRED') {
      if (typeof window !== 'undefined' && window.location.pathname !== '/change-password') {
        window.location.assign('/change-password');
      }
      return Promise.reject(error);
    }

    if (!originalRequest || status !== 401 || originalRequest._retry || isRefreshCall) {
      if (status === 401) {
        // The refresh itself failed (or this request was already a retry) —
        // there is no valid session left, so drop it. The UI is responsible
        // for redirecting to /login when it observes user === null.
        useAuthStore.getState().clearSession();
      }
      return Promise.reject(error);
    }

    originalRequest._retry = true;

    try {
      refreshInFlight ??= refreshAccessToken().finally(() => {
        refreshInFlight = null;
      });
      const newAccessToken = await refreshInFlight;
      originalRequest.headers.set('Authorization', `Bearer ${newAccessToken}`);
      return await apiClient(originalRequest);
    } catch (refreshError) {
      useAuthStore.getState().clearSession();
      return Promise.reject(refreshError);
    }
  },
);
