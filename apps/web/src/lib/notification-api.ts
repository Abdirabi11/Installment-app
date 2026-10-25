import type { StaffNotificationDto, StaffNotificationListDto } from '@alacak-takip/shared';

import { apiClient } from './api-client';
import { idempotencyHeaders, newIdempotencyKey } from './idempotency';


export const NOTIFICATIONS_QUERY_KEY = ['staff-notifications'] as const;

export const listNotifications = async (): Promise<StaffNotificationListDto> => {
  const response = await apiClient.get<StaffNotificationListDto>('/notifications', { params: { limit: 20 } });
  return response.data;
};



export const markNotificationRead = async (id: string): Promise<StaffNotificationDto> => {
  const response = await apiClient.post<StaffNotificationDto>(`/notifications/${id}/read`, undefined, idempotencyHeaders(newIdempotencyKey()));
  return response.data;
};

export const markAllNotificationsRead = async (): Promise<{ updated: number }> => {
  const response = await apiClient.post<{ updated: number }>('/notifications/read-all', undefined, idempotencyHeaders(newIdempotencyKey()));
  return response.data;
};
