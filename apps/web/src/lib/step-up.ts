import { isAxiosError } from 'axios';

import type { ApiErrorBody } from './errors';

// rbac.middleware.ts's ForbiddenError now carries the specific
// RbacDenialReason as its `code` (packages/api/src/security/errors.ts) —
// 'STEP_UP_REQUIRED' is the one case a client can recover from by itself
// (re-verify TOTP and retry), as opposed to ROLE_NOT_ELIGIBLE/
// PERMISSION_MISSING, which are just a flat denial.
export const isStepUpRequiredError = (error: unknown): boolean =>
  isAxiosError(error) &&
  error.response?.status === 403 &&
  (error.response.data as ApiErrorBody | undefined)?.error?.code === 'STEP_UP_REQUIRED';
