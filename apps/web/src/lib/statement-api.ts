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

// GET /statements/export — the Ekstre as a file (§19, §41.15). Fetched with
// the session's bearer token, then saved under the server's file name.
export const downloadStatement = async (customerId: string, fileId: string | undefined, format: 'PDF' | 'EXCEL'): Promise<void> => {
  const response = await apiClient.get<Blob>('/statements/export', {
    params: { customerId, format, ...(fileId ? { fileId } : {}) },
    responseType: 'blob',
  });
  const disposition = String(response.headers['content-disposition'] ?? '');
  const match = /filename\*=UTF-8''([^;]+)/.exec(disposition);
  const name = match?.[1] ? decodeURIComponent(match[1]) : `ekstre.${format === 'PDF' ? 'pdf' : 'xlsx'}`;
  const url = URL.createObjectURL(response.data);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
};
