import type { FieldValues, Path, UseFormSetError } from 'react-hook-form';

import { CRM_ERROR_MESSAGES } from '@/lib/crm-labels';
import { describeApiError, getValidationIssues } from '@/lib/errors';

// Server validation (VALIDATION_ERROR details) goes onto the matching form
// fields; anything else becomes one message above the buttons, in Turkish
// where the code is known (describeApiError → getApiErrorMessage fallback).
export const applyServerError = <T extends FieldValues>(error: unknown, setError: UseFormSetError<T>, fields: readonly Path<T>[]): string | null => {
  const issues = getValidationIssues(error).filter((i) => (fields as readonly string[]).includes(i.field));
  for (const issue of issues) setError(issue.field as Path<T>, { message: issue.message });
  return issues.length > 0 ? null : describeApiError(error, CRM_ERROR_MESSAGES);
};
