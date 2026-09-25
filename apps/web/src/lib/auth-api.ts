import type { ChangePasswordInput, LoginEnrollVerifyInput, LoginInput, LoginTotpInput } from '@alacak-takip/shared';

import { apiClient } from './api-client';
import type { AuthSuccessResponse, EnrollmentCompleteResponse, LoginResponse, TotpEnrollmentStart } from './auth-types';

export const login = async (input: LoginInput): Promise<LoginResponse> => {
  const response = await apiClient.post<LoginResponse>('/auth/login', input);
  return response.data;
};

export const loginTotp = async (input: LoginTotpInput): Promise<AuthSuccessResponse> => {
  const response = await apiClient.post<AuthSuccessResponse>('/auth/login/totp', input);
  return response.data;
};

// §6.1 forced enrollment. start generates a NEW secret on every call
// (replacing any pending one), so call it once per enrollment attempt.
export const loginEnrollStart = async (enrollmentToken: string): Promise<TotpEnrollmentStart> => {
  const response = await apiClient.post<TotpEnrollmentStart>('/auth/login/enroll/start', { enrollmentToken });
  return response.data;
};

export const loginEnrollVerify = async (input: LoginEnrollVerifyInput): Promise<EnrollmentCompleteResponse> => {
  const response = await apiClient.post<EnrollmentCompleteResponse>('/auth/login/enroll/verify', input);
  return response.data;
};

// Revokes the current session server-side (so the httpOnly refresh cookie
// can never be replayed after this) and clears it client-side either way —
// see auth.handlers.ts's logout: it always 204s, so there's nothing here to
// branch on.
export const logout = async (): Promise<void> => {
  await apiClient.post('/auth/logout');
};

// §6.1 step-up: refreshes this session's stepUpAt to now, valid for the
// next 5 minutes (STEP_UP_WINDOW_MS, rbac.ts) — see lib/step-up.ts for the
// hook that prompts for this and retries the action that needed it.
export const stepUp = async (code: string): Promise<{ stepUpAt: string }> => {
  const response = await apiClient.post<{ stepUpAt: string }>('/auth/step-up', { code });
  return response.data;
};

// Ends every other session of this user; this one continues.
export const changePassword = async (input: ChangePasswordInput): Promise<{ otherSessionsRevoked: number }> => {
  const response = await apiClient.post<{ otherSessionsRevoked: number }>('/auth/password', input);
  return response.data;
};
