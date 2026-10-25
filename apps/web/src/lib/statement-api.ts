import { apiClient } from './api-client';
import type { StatementResult } from './statement-types';




export const getStatement = async (customerId: string, fileId?: string): Promise<StatementResult> => {
  const response = await apiClient.get<StatementResult>('/statements', {
    params: { customerId, ...(fileId ? { fileId } : {}) },
  });
  return response.data;
};
