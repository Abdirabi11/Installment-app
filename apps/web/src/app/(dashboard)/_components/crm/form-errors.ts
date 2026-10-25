import type { FieldValues, Path, UseFormSetError } from 'react-hook-form';

import { CRM_ERROR_MESSAGES } from '@/lib/crm-labels';
import { describeApiError, getValidationIssues } from '@/lib/errors';




export const applyServerError = <T extends FieldValues>(error: unknown, setError: UseFormSetError<T>, fields: readonly Path<T>[]): string | null => {
  const issues = getValidationIssues(error).filter((i) => (fields as readonly string[]).includes(i.field));
  for (const issue of issues) setError(issue.field as Path<T>, { message: issue.message });
  return issues.length > 0 ? null : describeApiError(error, CRM_ERROR_MESSAGES);
};
