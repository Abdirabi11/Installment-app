import { isAxiosError } from 'axios';

import { getApiErrorCode } from './errors';
import { useAuthStore } from '@/store/auth.store';

// High-risk actions are confirmed with the user's own current password —
// the safeguard that replaced 2FA (client, 2026-10). The server decides
// (CONFIRM_PASSWORD_FOR_SENSITIVE_ACTIONS) and says so with the session;
// until it has, assume it is on — asking once too often is harmless,
// sending a sensitive request without the password only costs a retry.
export const usePasswordConfirmationRequired = (): boolean =>
  useAuthStore((s) => s.user?.confirmPasswordForSensitiveActions ?? true);

// Adds confirmPassword to a request body only when there is one to send.
export const withConfirmPassword = <T extends object>(body: T, confirmPassword: string | undefined): T | (T & { confirmPassword: string }) =>
  confirmPassword === undefined ? body : { ...body, confirmPassword };

export type PasswordConfirmationProblem =
  | { kind: 'wrong' }
  | { kind: 'required' }
  | { kind: 'locked'; minutes: number }
  | null;

// The three answers the confirmation step can give, so a dialog can keep
// itself open and say what is wrong next to the password field.
export const passwordConfirmationProblem = (error: unknown): PasswordConfirmationProblem => {
  const code = getApiErrorCode(error);
  if (code === 'PASSWORD_CONFIRMATION_FAILED') return { kind: 'wrong' };
  if (code === 'PASSWORD_CONFIRMATION_REQUIRED') return { kind: 'required' };
  if (code === 'PASSWORD_CONFIRMATION_RATE_LIMITED') {
    const seconds = isAxiosError(error) ? Number(error.response?.headers['retry-after']) : NaN;
    return { kind: 'locked', minutes: Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds / 60) : 15 };
  }
  return null;
};
