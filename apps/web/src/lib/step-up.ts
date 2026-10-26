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

// The user closed the TOTP prompt: the request was never retried, so
// nothing happened. Thrown by useStepUp's dialog (step-up-dialog.tsx).
export class StepUpCancelledError extends Error {
  constructor() {
    super('Kimlik doğrulama iptal edildi; işlem yapılmadı.');
    this.name = 'StepUpCancelledError';
  }
}

// Runs a PERM+2FA / step-up request; on STEP_UP_REQUIRED, asks for a fresh
// TOTP code and runs it once more. `attempt` must reuse the same
// Idempotency-Key: the refused first try released its claim (the 403 comes
// from rbacMiddleware, before the handler ran), so the retry is the one
// and only execution.
//
// Not handled here, deliberately: 403 MFA_REQUIRED. That means the session
// itself never passed 2FA — a fresh code on this session cannot fix it — so
// api-client.ts ends the session and the user signs in again through TOTP.
export const withStepUp = async <T>(attempt: () => Promise<T>, requestStepUp: () => Promise<void>): Promise<T> => {
  try {
    return await attempt();
  } catch (err) {
    if (!isStepUpRequiredError(err)) throw err;
    await requestStepUp();
    return attempt();
  }
};
