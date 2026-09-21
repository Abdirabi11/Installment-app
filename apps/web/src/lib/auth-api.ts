import type { LoginInput, LoginTotpInput } from '@alacak-takip/shared';

import { apiClient } from './api-client';
import type { AuthSuccessResponse, LoginResponse } from './auth-types';

export const login = async (input: LoginInput): Promise<LoginResponse> => {
  const response = await apiClient.post<LoginResponse>('/auth/login', input);
  return response.data;
};

export const loginTotp = async (input: LoginTotpInput): Promise<AuthSuccessResponse> => {
  const response = await apiClient.post<AuthSuccessResponse>('/auth/login/totp', input);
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
