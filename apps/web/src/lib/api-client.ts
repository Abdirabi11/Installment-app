import axios, { isAxiosError, type AxiosError, type InternalAxiosRequestConfig } from 'axios';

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
  // The refresh cookie is per browser, not per tab: signing in as someone
  // else in another tab replaces it. If this tab was signed in as a
  // different user, start over as the account now signed in rather than
  // mixing one user's screens and cache with another's token.
  const previous = useAuthStore.getState().user;
  if (previous && previous.id !== response.data.user.id) {
    if (typeof window !== 'undefined') window.location.assign('/'); // reloads even when already on /
    return new Promise<string>(() => {});
  }
  useAuthStore.getState().setSession(response.data.user, response.data.accessToken);
  return response.data.accessToken;
};

// A full page load, not a client-side route change: it drops every piece of
// in-memory state at once (React Query cache, auth store, socket, a
// refresh in flight), so nothing of the previous session survives.
const goToLogin = (): void => {
  if (typeof window !== 'undefined' && window.location.pathname !== '/login') {
    window.location.assign('/login');
  }
};

// The session is over (the refresh was rejected): sign out locally and go
// to the login page, silently. The request that discovered it is left
// pending instead of rejected, so no screen renders an error such as
// "Missing refresh token" in the moment before the page unloads.
const endSessionSilently = (): Promise<never> => {
  useAuthStore.getState().clearSession();
  goToLogin();
  return new Promise<never>(() => {});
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
  } catch (err) {
    // Rate-limited at page load: wait as the server asks (bounded) and try
    // once more before giving up, rather than bouncing a signed-in user to
    // the login page.
    const retryAfter = rateLimitedFor(err);
    if (retryAfter !== null) {
      await new Promise((resolve) => setTimeout(resolve, retryAfter));
      try {
        await refreshAccessToken();
        return true;
      } catch {
        // fall through
      }
    }
    useAuthStore.getState().clearSession();
    return false;
  }
};

const isSessionRejected = (err: unknown): boolean => {
  const status = isAxiosError(err) ? err.response?.status : undefined;
  return status === 401 || status === 403;
};

// ms to wait before retrying a 429, capped at 5 s; null if not a 429.
const rateLimitedFor = (err: unknown): number | null => {
  if (!isAxiosError(err) || err.response?.status !== 429) return null;
  const header = Number(err.response.headers['retry-after']);
  return Math.min(Number.isFinite(header) && header > 0 ? header * 1000 : 1000, 5000);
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
      return endSessionSilently();
    }
    // An account on a temporary password can do nothing but change it.
    if (status === 403 && errorCode === 'PASSWORD_CHANGE_REQUIRED') {
      if (typeof window !== 'undefined' && window.location.pathname !== '/change-password') {
        window.location.assign('/change-password');
      }
      return Promise.reject(error);
    }

    // A 401 means "your access token is no good" only for a request that
    // carried one. The sign-in endpoints (login, 2FA at login, enrollment)
    // are sent without it, and their 401 is the real answer — a wrong
    // password or code — to show on the form, never a cue to refresh.
    const hadAccessToken = originalRequest?.headers?.has('Authorization') ?? false;
    // A retry that still gets 401 right after a successful refresh is that
    // endpoint's own answer (a wrong step-up code, a wrong current password),
    // not a dead session: show it and keep the user signed in.
    if (!originalRequest || status !== 401 || !hadAccessToken || originalRequest._retry || isRefreshCall) {
      return Promise.reject(error);
    }

    originalRequest._retry = true;

    let newAccessToken: string;
    try {
      refreshInFlight ??= refreshAccessToken().finally(() => {
        refreshInFlight = null;
      });
      newAccessToken = await refreshInFlight;
    } catch (refreshError) {
      // Only a refresh the server *rejected* means the session is over. A
      // 429 (rate limit), a 5xx or a dropped connection says nothing about
      // the session — signing the user out for it lost their work.
      if (isSessionRejected(refreshError)) {
        return endSessionSilently();
      }
      return Promise.reject(refreshError);
    }
    // Outside the try: an ordinary error from the retried request (a 422, a
    // 409) is that request's answer, not a reason to end the session.
    originalRequest.headers.set('Authorization', `Bearer ${newAccessToken}`);
    return apiClient(originalRequest);
  },
);
