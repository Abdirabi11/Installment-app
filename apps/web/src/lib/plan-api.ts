import { apiClient } from './api-client';
import { idempotencyHeaders } from './idempotency';
import type { ActivatePlanRequest, CreatePlanRequest, Plan, PlanVersion } from './plan-types';

// The file history: every version that was in force, newest first (§24).
export const listPlanVersions = async (fileId: string): Promise<PlanVersion[]> =>
  (await apiClient.get<{ items: PlanVersion[] }>(`/files/${fileId}/plans`)).data.items;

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
