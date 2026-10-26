import { apiClient } from './api-client';
import type { StatementResult } from './statement-types';

// statementQuerySchema (packages/shared) requires customerId — a statement
// is fundamentally customer-scoped (running balance can span files),
// fileId only narrows it.
export const getStatement = async (customerId: string, fileId?: string): Promise<StatementResult> => {
  const response = await apiClient.get<StatementResult>('/statements', {
    params: { customerId, ...(fileId ? { fileId } : {}) },
  });
  return response.data;
};
