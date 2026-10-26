// Mirrors packages/api/src/handlers/auth.handlers.ts's toAuthResponse() DTO
// and the Role enum from the Prisma schema. The backend has no shared
// response-DTO package yet (packages/shared only holds request-side Zod
// schemas), so this is a deliberate, small duplication of the response
// shape rather than a wrong-direction dependency from shared back onto
// backend internals.
export type Role = 'COLLECTION_AGENT' | 'BRANCH_MANAGER' | 'ACCOUNTING' | 'GENERAL_MANAGER' | 'SYSTEM_ADMIN';

export type AuthUser = {
  id: string;
  email: string;
  fullName: string;
  role: Role;
  branchId: string | null;
  // Still on an administrator-issued temporary password: the API refuses
  // everything except POST /auth/password until it is changed.
  mustChangePassword: boolean;
};

export type AuthSuccessResponse = {
  accessToken: string;
  user: AuthUser;
};

// login returns this instead of AuthSuccessResponse when the account has
// TOTP enabled (any role) — §6.1.
export type MfaRequiredResponse = {
  mfaRequired: true;
  mfaToken: string;
};

// ...and this when the role requires TOTP (ACCOUNTING / GENERAL_MANAGER /
// SYSTEM_ADMIN) but it isn't set up yet: no session until enrollment is done.
export type EnrollmentRequiredResponse = {
  enrollmentRequired: true;
  enrollmentToken: string;
};

export type LoginResponse = AuthSuccessResponse | MfaRequiredResponse | EnrollmentRequiredResponse;

export const isMfaRequired = (response: LoginResponse): response is MfaRequiredResponse =>
  'mfaRequired' in response && response.mfaRequired === true;

export const isEnrollmentRequired = (response: LoginResponse): response is EnrollmentRequiredResponse =>
  'enrollmentRequired' in response && response.enrollmentRequired === true;

export type TotpEnrollmentStart = {
  secret: string;
  otpauthUrl: string;
};

// Recovery codes are returned exactly once, here — the server keeps only hashes.
export type EnrollmentCompleteResponse = AuthSuccessResponse & {
  recoveryCodes: string[];
};
