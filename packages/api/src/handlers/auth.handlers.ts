import type { ChangePasswordInput, LoginInput } from '@alacak-takip/shared';
import type { Permission, User } from '@prisma/client';
import type { Request, Response } from 'express';

import { env } from '../config/env.js';
import { prisma } from '../db.js';
import { getTraceContext } from '../middlewares/traceContext.js';
import { UnauthorizedError } from '../security/errors.js';
import { signAccessToken } from '../security/jwt.js';
import { verifyPassword, verifyPasswordAgainstDummy } from '../security/password.js';
import { writeSecurityEvent } from '../services/audit.service.js';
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
// The special permissions the user holds right now (granted, not expired)
// — so the web shows an action only to someone who may use it (role AND
// grant). A UX hint only: every request is authorized server-side again.
const livePermissions = async (userId: string, now: Date): Promise<Permission[]> =>
  (
    await prisma.userPermission.findMany({
      where: { userId, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
      select: { permission: true },
      orderBy: { permission: 'asc' },
    })
  ).map((p) => p.permission);

const toAuthResponse = (user: User, accessToken: string, permissions: Permission[]) => ({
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
    // Whether high-risk actions ask for the current password
    // (CONFIRM_PASSWORD_FOR_SENSITIVE_ACTIONS) — a server setting, sent with
    // the session so the web shows the password field only when it is needed.
    confirmPasswordForSensitiveActions: env.CONFIRM_PASSWORD_FOR_SENSITIVE_ACTIONS,
    permissions,
  },
});

const sessionMetaFrom = (req: Request): { ip: string | null; userAgent: string | null } => ({
  ip: req.ip ?? null,
  userAgent: req.header('user-agent') ?? null,
});

const issueSession = async (user: User, req: Request, res: Response): Promise<ReturnType<typeof toAuthResponse>> => {
  const { session, refreshToken } = await createSession(user.id, sessionMetaFrom(req));
  const accessToken = await signAccessToken({
    sub: user.id,
    role: user.role,
    branchId: user.branchId,
    sessionId: session.id,
  });
  setRefreshCookie(res, refreshToken, session.expiresAt);
  await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
  return toAuthResponse(user, accessToken, await livePermissions(user.id, new Date()));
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

  res.status(200).json(await issueSession(user, req, res));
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
    res.status(200).json(toAuthResponse(user, accessToken, await livePermissions(user.id, new Date())));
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
