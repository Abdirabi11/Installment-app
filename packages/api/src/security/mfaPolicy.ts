import { Role } from '@prisma/client';

import { ForbiddenError } from './errors.js';

// §6.1 — "2FA: TOTP mandatory for ACCOUNTING, GENERAL_MANAGER, SYSTEM_ADMIN."
// The single place this list lives: login, the auth middleware and the
// socket handshake all read it from here.
export const MFA_MANDATORY_ROLES: readonly Role[] = [Role.ACCOUNTING, Role.GENERAL_MANAGER, Role.SYSTEM_ADMIN];

export const isMfaMandatory = (role: Role): boolean => MFA_MANDATORY_ROLES.includes(role);

// Enforced on every authenticated request, not only at login: an access
// token for a mandatory-MFA role is honoured only if the session behind it
// actually passed 2FA (the `mfa` claim, from Session.mfaAt). That is what
// closes out sessions minted by password-only logins before enforcement
// existed — they can refresh, but never into a usable token.
export const assertMfaSatisfied = (token: { role: Role; mfa: boolean }): void => {
  if (isMfaMandatory(token.role) && !token.mfa) {
    throw new ForbiddenError('Two-factor authentication is required for this role', 'MFA_REQUIRED');
  }
};
