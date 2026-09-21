import type { LoginInput, LoginTotpInput, StepUpInput } from '@alacak-takip/shared';
import type { Role, User } from '@prisma/client';
import type { Request, Response } from 'express';

import { env } from '../config/env.js';
import { prisma } from '../db.js';
import { decrypt } from '../security/encryption.js';
import { UnauthorizedError } from '../security/errors.js';
import { signAccessToken, signMfaChallenge, verifyMfaChallenge } from '../security/jwt.js';
import { verifyPassword } from '../security/password.js';
import { verifyTotp } from '../security/totp.js';
import { writeSecurityEvent } from '../services/audit.service.js';
import {
  createSession,
  RefreshTokenInvalidError,
  RefreshTokenReuseError,
  revokeSessionByToken,
  rotateSession,
} from '../services/session.service.js';

const REFRESH_COOKIE_NAME = 'refresh_token';
const REFRESH_COOKIE_PATH = '/auth';

// TOTP mandatory for these roles — §6.1.
const TOTP_MANDATORY_ROLES: readonly Role[] = ['ACCOUNTING', 'GENERAL_MANAGER', 'SYSTEM_ADMIN'];

const setRefreshCookie = (res: Response, token: string, expiresAt: Date): void => {
  res.cookie(REFRESH_COOKIE_NAME, token, {
    httpOnly: true,
    secure: env.NODE_ENV === 'production',
    sameSite: 'strict',
    expires: expiresAt,
    path: REFRESH_COOKIE_PATH,
    ...(env.COOKIE_DOMAIN ? { domain: env.COOKIE_DOMAIN } : {}),
  });
};

const clearRefreshCookie = (res: Response): void => {
  res.clearCookie(REFRESH_COOKIE_NAME, { path: REFRESH_COOKIE_PATH });
};

// Explicit DTO mapper — never res.json(entity) — §6.3.
const toAuthResponse = (user: User, accessToken: string) => ({
  accessToken,
  user: {
    id: user.id,
    email: user.email,
    fullName: user.fullName,
    role: user.role,
    branchId: user.branchId,
  },
});

const sessionMetaFrom = (req: Request): { ip: string | null; userAgent: string | null } => ({
  ip: req.ip ?? null,
  userAgent: req.header('user-agent') ?? null,
});

const completeLogin = async (user: User, req: Request, res: Response): Promise<void> => {
  const { session, refreshToken } = await createSession(user.id, sessionMetaFrom(req));
  const accessToken = await signAccessToken({
    sub: user.id,
    role: user.role,
    branchId: user.branchId,
    sessionId: session.id,
  });
  setRefreshCookie(res, refreshToken, session.expiresAt);
  await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
  res.status(200).json(toAuthResponse(user, accessToken));
};

export const login = async (req: Request, res: Response): Promise<void> => {
  const { email, password } = req.body as LoginInput;
  const meta = sessionMetaFrom(req);

  const user = await prisma.user.findUnique({ where: { email } });
  if (!user || !user.isActive || !(await verifyPassword(user.passwordHash, password))) {
    // §14.1 "failed logins by account and IP" — recorded even when the
    // account doesn't exist or is inactive, so a login-guessing spray is
    // visible on the security screen the same as a wrong password would be.
    await writeSecurityEvent({
      eventType: 'LOGIN_FAILED',
      userId: user?.id ?? null,
      entityType: 'User',
      entityId: user?.id ?? email,
      ip: meta.ip,
      userAgent: meta.userAgent,
      note: !user ? 'unknown_email' : !user.isActive ? 'inactive_account' : 'invalid_password',
    });
    throw new UnauthorizedError('Invalid credentials');
  }

  if (TOTP_MANDATORY_ROLES.includes(user.role) && user.totpEnabled) {
    const mfaToken = await signMfaChallenge({ sub: user.id });
    res.status(200).json({ mfaRequired: true, mfaToken });
    return;
  }

  await completeLogin(user, req, res);
};

export const loginTotp = async (req: Request, res: Response): Promise<void> => {
  const { mfaToken, code } = req.body as LoginTotpInput;

  let userId: string;
  try {
    ({ sub: userId } = await verifyMfaChallenge(mfaToken));
  } catch {
    throw new UnauthorizedError('Invalid or expired MFA challenge');
  }

  const meta = sessionMetaFrom(req);
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || !user.isActive || !user.totpSecret) {
    await writeSecurityEvent({
      eventType: 'LOGIN_FAILED',
      userId: user?.id ?? null,
      entityType: 'User',
      entityId: user?.id ?? userId,
      ip: meta.ip,
      userAgent: meta.userAgent,
      note: 'invalid_credentials_at_totp_step',
    });
    throw new UnauthorizedError('Invalid credentials');
  }
  if (!verifyTotp(code, decrypt(user.totpSecret))) {
    await writeSecurityEvent({
      eventType: 'LOGIN_FAILED',
      userId: user.id,
      entityType: 'User',
      entityId: user.id,
      ip: meta.ip,
      userAgent: meta.userAgent,
      note: 'invalid_totp',
    });
    throw new UnauthorizedError('Invalid TOTP code');
  }

  await completeLogin(user, req, res);
};

export const refresh = async (req: Request, res: Response): Promise<void> => {
  const cookies = req.cookies as Record<string, string> | undefined;
  const token = cookies?.[REFRESH_COOKIE_NAME];
  if (!token) {
    throw new UnauthorizedError('Missing refresh token');
  }

  try {
    const { session, refreshToken, userId } = await rotateSession(token, sessionMetaFrom(req));
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    const accessToken = await signAccessToken({
      sub: user.id,
      role: user.role,
      branchId: user.branchId,
      sessionId: session.id,
    });
    setRefreshCookie(res, refreshToken, session.expiresAt);
    res.status(200).json(toAuthResponse(user, accessToken));
  } catch (err) {
    clearRefreshCookie(res);
    if (err instanceof RefreshTokenReuseError || err instanceof RefreshTokenInvalidError) {
      throw new UnauthorizedError('Invalid refresh token');
    }
    throw err;
  }
};

// No authMiddleware: the refresh cookie itself is the credential here, the
// same as /auth/refresh — logout must still work if the access token has
// already expired. Always 204s and clears the cookie even when the token
// is missing/unknown/already revoked, so the client never has a reason to
// treat "logout" as something that can fail.
export const logout = async (req: Request, res: Response): Promise<void> => {
  const cookies = req.cookies as Record<string, string> | undefined;
  const token = cookies?.[REFRESH_COOKIE_NAME];

  if (token) {
    const meta = sessionMetaFrom(req);
    const revoked = await revokeSessionByToken(token);
    if (revoked) {
      // §14 "Always audited: ... session revocation".
      await writeSecurityEvent({
        eventType: 'SESSION_REVOKED',
        userId: revoked.userId,
        entityType: 'Session',
        entityId: revoked.sessionId,
        ip: meta.ip,
        userAgent: meta.userAgent,
        note: 'user_logout',
      });
    }
  }

  clearRefreshCookie(res);
  res.status(204).send();
};

export const stepUp = async (req: Request, res: Response): Promise<void> => {
  if (!req.auth) {
    throw new UnauthorizedError('Authentication required');
  }
  const { code } = req.body as StepUpInput;

  const user = await prisma.user.findUnique({ where: { id: req.auth.userId } });
  if (!user?.totpSecret || !user.totpEnabled) {
    throw new UnauthorizedError('TOTP is not enabled for this account');
  }
  if (!verifyTotp(code, decrypt(user.totpSecret))) {
    const meta = sessionMetaFrom(req);
    await writeSecurityEvent({
      eventType: 'STEP_UP_FAILED',
      userId: user.id,
      entityType: 'User',
      entityId: user.id,
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
    throw new UnauthorizedError('Invalid TOTP code');
  }

  const stepUpAt = new Date();
  await prisma.session.update({ where: { id: req.auth.sessionId }, data: { stepUpAt } });
  res.status(200).json({ stepUpAt: stepUpAt.toISOString() });
};
