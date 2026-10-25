import { Role } from '@prisma/client';

import { ForbiddenError } from './errors.js';




export const MFA_MANDATORY_ROLES: readonly Role[] = [Role.ACCOUNTING, Role.GENERAL_MANAGER, Role.SYSTEM_ADMIN];

export const isMfaMandatory = (role: Role): boolean => MFA_MANDATORY_ROLES.includes(role);






export const assertMfaSatisfied = (token: { role: Role; mfa: boolean }): void => {
  if (isMfaMandatory(token.role) && !token.mfa) {
    throw new ForbiddenError('Two-factor authentication is required for this role', 'MFA_REQUIRED');
  }
};
