import type {
  LoginEnrollStartInput,
  LoginEnrollVerifyInput,
  LoginInput,
  LoginRecoveryCodeInput,
  ChangePasswordInput,
  LoginTotpInput,
  StepUpInput,
  TotpEnrollVerifyInput,
} from '@alacak-takip/shared';
import type { User } from '@prisma/client';
import type { Request, Response } from 'express';

import { env } from '../config/env.js';
import { prisma } from '../db.js';
import { getTraceContext } from '../middlewares/traceContext.js';
import { UnauthorizedError } from '../security/errors.js';
import {
  signAccessToken,
  signMfaChallenge,
  signTotpEnrollmentToken,
  verifyMfaChallenge,
  verifyTotpEnrollmentToken,
} from '../security/jwt.js';
import { assertMfaSatisfied, isMfaMandatory } from '../security/mfaPolicy.js';
import { verifyPassword, verifyPasswordAgainstDummy } from '../security/password.js';
import { writeSecurityEvent } from '../services/audit.service.js';
import {
  completeTotpEnrollment,
  consumeRecoveryCode,
  countUnusedRecoveryCodes,
  startTotpEnrollment,
  verifyTotpForUser,
} from '../services/mfa.service.js';
import { changePassword } from '../services/password.service.js';
import {
  createSession,
  RefreshTokenInvalidError,
  RefreshTokenReuseError,
  revokeSessionByToken,
  rotateSession,
} from '../services/session.service.js';

const REFRESH_COOKIE_NAME = 'refresh_token';
const REFRESH_COOKIE_PATH = '/auth';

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
    // true for an account still on its administrator-issued temporary
    // password: every route but POST /auth/password refuses it until changed.
    mustChangePassword: user.mustChangePassword,
  },
});

const sessionMetaFrom = (req: Request): { ip: string | null; userAgent: string | null } => ({
  ip: req.ip ?? null,
  userAgent: req.header('user-agent') ?? null,
});

// mfaAt: when a second factor was verified for this login, or null for a
// password-only login — which is only ever reached for roles outside
// MFA_MANDATORY_ROLES without TOTP enabled (see login below).
const issueSession = async (
  user: User,
  req: Request,
  res: Response,
  mfaAt: Date | null,
): Promise<ReturnType<typeof toAuthResponse>> => {
  const { session, refreshToken } = await createSession(user.id, sessionMetaFrom(req), mfaAt);
  const accessToken = await signAccessToken({
    sub: user.id,
    role: user.role,
    branchId: user.branchId,
    sessionId: session.id,
    mfa: mfaAt !== null,
  });
  setRefreshCookie(res, refreshToken, session.expiresAt);
  await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
  return toAuthResponse(user, accessToken);
};

const challengeFailed = async (
  req: Request,
  userId: string | null,
  entityId: string,
  note: string,
): Promise<never> => {
  const meta = sessionMetaFrom(req);
  await writeSecurityEvent({
    eventType: 'LOGIN_FAILED',
    userId,
    entityType: 'User',
    entityId,
    ip: meta.ip,
    userAgent: meta.userAgent,
    note,
  });
  throw new UnauthorizedError('Invalid credentials');
};

const userFromMfaChallenge = async (req: Request, mfaToken: string): Promise<User> => {
  let userId: string;
  try {
    ({ sub: userId } = await verifyMfaChallenge(mfaToken));
  } catch {
    throw new UnauthorizedError('Invalid or expired MFA challenge');
  }
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || !user.isActive || !user.totpEnabled) {
    return challengeFailed(req, user?.id ?? null, user?.id ?? userId, 'invalid_credentials_at_totp_step');
  }
  return user;
};

const userFromEnrollmentToken = async (enrollmentToken: string): Promise<User> => {
  let userId: string;
  try {
    ({ sub: userId } = await verifyTotpEnrollmentToken(enrollmentToken));
  } catch {
    throw new UnauthorizedError('Invalid or expired enrollment token');
  }
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || !user.isActive) {
    throw new UnauthorizedError('Invalid credentials');
  }
  return user;
};

export const login = async (req: Request, res: Response): Promise<void> => {
  const { email, password } = req.body as LoginInput;
  const meta = sessionMetaFrom(req);

  const user = await prisma.user.findUnique({ where: { email } });
  // Every failure path pays for exactly one Argon2id verification — unknown
  // email (against a dummy hash) and inactive account included — so response
  // time can't be used to enumerate registered or deactivated emails.
  const passwordMatches = user
    ? await verifyPassword(user.passwordHash, password)
    : await verifyPasswordAgainstDummy(password);
  if (!user || !user.isActive || !passwordMatches) {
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

  // §6.1. Anyone who has TOTP enabled is challenged — not only the
  // mandatory roles: a branch manager who enrolled for step-up gets the
  // same protection at login.
  if (user.totpEnabled) {
    const mfaToken = await signMfaChallenge({ sub: user.id });
    res.status(200).json({ mfaRequired: true, mfaToken });
    return;
  }

  // A mandatory-MFA role without TOTP gets no session at all — only a
  // short-lived token whose single use is to enroll. The password alone
  // never yields an access token for these roles.
  if (isMfaMandatory(user.role)) {
    const enrollmentToken = await signTotpEnrollmentToken({ sub: user.id });
    res.status(200).json({ enrollmentRequired: true, enrollmentToken });
    return;
  }

  res.status(200).json(await issueSession(user, req, res, null));
};

export const loginTotp = async (req: Request, res: Response): Promise<void> => {
  const { mfaToken, code } = req.body as LoginTotpInput;
  const user = await userFromMfaChallenge(req, mfaToken);
  const now = new Date();

  if (!(await verifyTotpForUser(user.id, code, now))) {
    await challengeFailed(req, user.id, user.id, 'invalid_totp');
  }

  res.status(200).json(await issueSession(user, req, res, now));
};

// §6.1 recovery codes — the fallback second factor when the authenticator
// app is unavailable. Single use; every use is a security event.
export const loginRecoveryCode = async (req: Request, res: Response): Promise<void> => {
  const { mfaToken, recoveryCode } = req.body as LoginRecoveryCodeInput;
  const user = await userFromMfaChallenge(req, mfaToken);
  const now = new Date();

  if (!(await consumeRecoveryCode(user.id, recoveryCode, now))) {
    await challengeFailed(req, user.id, user.id, 'invalid_recovery_code');
  }

  const meta = sessionMetaFrom(req);
  const remaining = await countUnusedRecoveryCodes(user.id);
  await writeSecurityEvent({
    eventType: 'RECOVERY_CODE_USED',
    userId: user.id,
    entityType: 'User',
    entityId: user.id,
    ip: meta.ip,
    userAgent: meta.userAgent,
    note: `remaining=${remaining}`,
  });

  res.status(200).json({ ...(await issueSession(user, req, res, now)), recoveryCodesRemaining: remaining });
};

// Forced enrollment for mandatory-MFA roles, authenticated only by the
// enrollment token /auth/login issued after a correct password.
export const loginEnrollStart = async (req: Request, res: Response): Promise<void> => {
  const { enrollmentToken } = req.body as LoginEnrollStartInput;
  const user = await userFromEnrollmentToken(enrollmentToken);
  res.status(200).json(await startTotpEnrollment(user.id));
};

// Verifying the first code both enables TOTP and completes the login — the
// session is born MFA-verified. The recovery codes are returned exactly once.
export const loginEnrollVerify = async (req: Request, res: Response): Promise<void> => {
  const { enrollmentToken, code } = req.body as LoginEnrollVerifyInput;
  const user = await userFromEnrollmentToken(enrollmentToken);
  const now = new Date();
  const { recoveryCodes } = await completeTotpEnrollment(user.id, code, now, getTraceContext(), sessionMetaFrom(req));
  const enrolled = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
  res.status(200).json({ ...(await issueSession(enrolled, req, res, now)), recoveryCodes });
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
    const mfa = session.mfaAt !== null;
    // A password-only session of a mandatory-MFA role (minted before
    // enforcement existed) can never refresh into a usable token — say so
    // here rather than hand out a token every request will refuse.
    assertMfaSatisfied({ role: user.role, mfa });
    const accessToken = await signAccessToken({
      sub: user.id,
      role: user.role,
      branchId: user.branchId,
      sessionId: session.id,
      mfa,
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
  const now = new Date();

  const user = await prisma.user.findUnique({ where: { id: req.auth.userId } });
  if (!user?.totpEnabled) {
    throw new UnauthorizedError('TOTP is not enabled for this account');
  }
  if (!(await verifyTotpForUser(user.id, code, now))) {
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

  // A verified step-up also proves the second factor for this session, so a
  // session that started password-only (optional-MFA roles) becomes MFA'd.
  const session = await prisma.session.findUniqueOrThrow({ where: { id: req.auth.sessionId } });
  await prisma.session.update({
    where: { id: session.id },
    data: { stepUpAt: now, ...(session.mfaAt ? {} : { mfaAt: now }) },
  });
  res.status(200).json({ stepUpAt: now.toISOString() });
};

// Voluntary enrollment by a signed-in user (any role — e.g. a branch
// manager, whose PERM+2FA operations need step-up). Mandatory-MFA roles
// never reach these with TOTP disabled: authMiddleware refuses their
// tokens until the session is MFA'd, and they enroll at login instead.
export const totpEnrollStart = async (req: Request, res: Response): Promise<void> => {
  if (!req.auth) {
    throw new UnauthorizedError('Authentication required');
  }
  res.status(200).json(await startTotpEnrollment(req.auth.userId));
};

export const totpEnrollVerify = async (req: Request, res: Response): Promise<void> => {
  if (!req.auth) {
    throw new UnauthorizedError('Authentication required');
  }
  const { code } = req.body as TotpEnrollVerifyInput;
  const now = new Date();
  const { recoveryCodes } = await completeTotpEnrollment(req.auth.userId, code, now, getTraceContext(), sessionMetaFrom(req));
  await prisma.session.update({ where: { id: req.auth.sessionId }, data: { mfaAt: now } });
  res.status(200).json({ recoveryCodes });
};

// §6.1 self-service password change — and the only route an account on a
// temporary password may use (authMiddlewareAllowingPasswordChange).
// Deliberately not behind idempotencyMiddleware: its request hash would be
// computed over a body holding two passwords, and a double-submit is already
// harmless (the second fails CURRENT_PASSWORD_INCORRECT and changes nothing).
export const changePasswordHandler = async (req: Request, res: Response): Promise<void> => {
  if (!req.auth) {
    throw new UnauthorizedError('Authentication required');
  }
  const { currentPassword, newPassword } = req.body as ChangePasswordInput;
  const result = await changePassword(
    req.auth.userId,
    req.auth.sessionId,
    currentPassword,
    newPassword,
    new Date(),
    getTraceContext(),
    sessionMetaFrom(req),
  );
  res.status(200).json(result);
};
