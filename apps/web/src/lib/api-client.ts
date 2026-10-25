import axios, { isAxiosError, type AxiosError, type InternalAxiosRequestConfig } from 'axios';

import { useAuthStore } from '@/store/auth.store';

import type { AuthSuccessResponse } from './auth-types';

export const API_BASE_URL = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3000';




export const apiClient = axios.create({
  baseURL: API_BASE_URL,
  withCredentials: true,
});




apiClient.interceptors.request.use((config) => {
  const { accessToken } = useAuthStore.getState();
  if (accessToken) {
    config.headers.set('Authorization', `Bearer ${accessToken}`);
  }
  return config;
});

type RetryableRequestConfig = InternalAxiosRequestConfig & { _retry?: boolean };





const refreshAccessToken = async (): Promise<string> => {
  const response = await axios.post<AuthSuccessResponse>(`${API_BASE_URL}/auth/refresh`, undefined, {
    withCredentials: true,
  });
  
  
  
  
  const previous = useAuthStore.getState().user;
  if (previous && previous.id !== response.data.user.id) {
    if (typeof window !== 'undefined') window.location.assign('/'); 
    return new Promise<string>(() => {});
  }
  useAuthStore.getState().setSession(response.data.user, response.data.accessToken);
  return response.data.accessToken;
};




const goToLogin = (): void => {
  if (typeof window !== 'undefined' && window.location.pathname !== '/login') {
    window.location.assign('/login');
  }
};





const endSessionSilently = (): Promise<never> => {
  useAuthStore.getState().clearSession();
  goToLogin();
  return new Promise<never>(() => {});
};








export const restoreSession = async (): Promise<boolean> => {
  try {
    await refreshAccessToken();
    return true;
  } catch (err) {
    
    
    
    const retryAfter = rateLimitedFor(err);
    if (retryAfter !== null) {
      await new Promise((resolve) => setTimeout(resolve, retryAfter));
      try {
        await refreshAccessToken();
        return true;
      } catch {
        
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


const rateLimitedFor = (err: unknown): number | null => {
  if (!isAxiosError(err) || err.response?.status !== 429) return null;
  const header = Number(err.response.headers['retry-after']);
  return Math.min(Number.isFinite(header) && header > 0 ? header * 1000 : 1000, 5000);
};





let refreshInFlight: Promise<string> | null = null;

apiClient.interceptors.response.use(
  (response) => response,
  async (error: AxiosError) => {
    const originalRequest = error.config as RetryableRequestConfig | undefined;
    const status = error.response?.status;
    const isRefreshCall = originalRequest?.url?.includes('/auth/refresh') ?? false;

    
    
    
    
    const errorCode = (error.response?.data as { error?: { code?: string } } | undefined)?.error?.code;
    if (status === 403 && errorCode === 'MFA_REQUIRED') {
      return endSessionSilently();
    }
    
    if (status === 403 && errorCode === 'PASSWORD_CHANGE_REQUIRED') {
      if (typeof window !== 'undefined' && window.location.pathname !== '/change-password') {
        window.location.assign('/change-password');
      }
      return Promise.reject(error);
    }

    
    
    
    
    const hadAccessToken = originalRequest?.headers?.has('Authorization') ?? false;
    
    
    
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
      
      
      
      if (isSessionRejected(refreshError)) {
        return endSessionSilently();
      }
      return Promise.reject(refreshError);
    }
    
    
    originalRequest.headers.set('Authorization', `Bearer ${newAccessToken}`);
    return apiClient(originalRequest);
  },
);
