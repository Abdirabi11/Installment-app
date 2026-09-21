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
};

export type AuthSuccessResponse = {
  accessToken: string;
  user: AuthUser;
};

// login returns this instead of AuthSuccessResponse when the account's role
// requires TOTP (ACCOUNTING / GENERAL_MANAGER / SYSTEM_ADMIN) and has it
// enabled — §6.1.
export type MfaRequiredResponse = {
  mfaRequired: true;
  mfaToken: string;
};

export type LoginResponse = AuthSuccessResponse | MfaRequiredResponse;

export const isMfaRequired = (response: LoginResponse): response is MfaRequiredResponse =>
  'mfaRequired' in response && response.mfaRequired === true;
