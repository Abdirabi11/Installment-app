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



export const loginEnrollStart = async (enrollmentToken: string): Promise<TotpEnrollmentStart> => {
  const response = await apiClient.post<TotpEnrollmentStart>('/auth/login/enroll/start', { enrollmentToken });
  return response.data;
};

export const loginEnrollVerify = async (input: LoginEnrollVerifyInput): Promise<EnrollmentCompleteResponse> => {
  const response = await apiClient.post<EnrollmentCompleteResponse>('/auth/login/enroll/verify', input);
  return response.data;
};





export const logout = async (): Promise<void> => {
  await apiClient.post('/auth/logout');
};




export const stepUp = async (code: string): Promise<{ stepUpAt: string }> => {
  const response = await apiClient.post<{ stepUpAt: string }>('/auth/step-up', { code });
  return response.data;
};


export const changePassword = async (input: ChangePasswordInput): Promise<{ otherSessionsRevoked: number }> => {
  const response = await apiClient.post<{ otherSessionsRevoked: number }>('/auth/password', input);
  return response.data;
};
