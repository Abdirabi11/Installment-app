import type { ChangePasswordInput, LoginInput } from '@alacak-takip/shared';

import { apiClient } from './api-client';
import type { AuthSuccessResponse } from './auth-types';

export const login = async (input: LoginInput): Promise<AuthSuccessResponse> => {
  const response = await apiClient.post<AuthSuccessResponse>('/auth/login', input);
  return response.data;
};

// Revokes the current session server-side (so the httpOnly refresh cookie
// can never be replayed after this) and clears it client-side either way —
// see auth.handlers.ts's logout: it always 204s, so there's nothing here to
// branch on.
export const logout = async (): Promise<void> => {
  await apiClient.post('/auth/logout');
};

// Ends every other session of this user; this one continues.
export const changePassword = async (input: ChangePasswordInput): Promise<{ otherSessionsRevoked: number }> => {
  const response = await apiClient.post<{ otherSessionsRevoked: number }>('/auth/password', input);
  return response.data;
};
