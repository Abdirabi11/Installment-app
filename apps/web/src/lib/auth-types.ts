





export type Role = 'COLLECTION_AGENT' | 'BRANCH_MANAGER' | 'ACCOUNTING' | 'GENERAL_MANAGER' | 'SYSTEM_ADMIN';

export type AuthUser = {
  id: string;
  email: string;
  fullName: string;
  role: Role;
  branchId: string | null;
  
  
  mustChangePassword: boolean;
};

export type AuthSuccessResponse = {
  accessToken: string;
  user: AuthUser;
};



export type MfaRequiredResponse = {
  mfaRequired: true;
  mfaToken: string;
};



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


export type EnrollmentCompleteResponse = AuthSuccessResponse & {
  recoveryCodes: string[];
};
