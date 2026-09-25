import { apiClient } from './api-client';
import { idempotencyHeaders } from './idempotency';
import type { ActivatePlanRequest, CreatePlanRequest, Plan } from './plan-types';

export const getActivePlan = async (fileId: string): Promise<Plan> => {
  const response = await apiClient.get<Plan>(`/files/${fileId}/plans/active`);
  return response.data;
};

export const createPlan = async (fileId: string, input: CreatePlanRequest, idempotencyKey: string): Promise<Plan> => {
  const response = await apiClient.post<Plan>(`/files/${fileId}/plans`, input, idempotencyHeaders(idempotencyKey));
  return response.data;
};

export const activatePlan = async (
  fileId: string,
  planId: string,
  input: ActivatePlanRequest,
  idempotencyKey: string,
): Promise<Plan> => {
  const response = await apiClient.post<Plan>(`/files/${fileId}/plans/${planId}/activate`, input, idempotencyHeaders(idempotencyKey));
  return response.data;
};
