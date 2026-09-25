import { randomUUID } from 'node:crypto';

import type { Session } from '@prisma/client';

import { prisma } from '../db.js';
import { logWithContext } from '../observability/logger.js';
import { generateRefreshToken, hashRefreshToken } from '../security/refreshToken.js';
import { UnauthorizedError } from '../security/errors.js';
import { writeSecurityEvent } from './audit.service.js';

const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

export class RefreshTokenInvalidError extends Error {}
export class RefreshTokenReuseError extends Error {}

export type SessionMeta = { ip: string | null; userAgent: string | null };
export type IssuedSession = { session: Session; refreshToken: string };

// ══════════ Per-request session liveness — §6.1 "revocable server-side" ══════════
// An access token is a 15-minute JWT; without this, terminating a session
// (admin, logout, reuse detection, 2FA reset) left its access tokens working
// until they expired. Checked on every authenticated request and socket
// handshake.
//
// Liveness is judged per rotation *family*, not per row: refresh rotation
// consumes the current row and issues its successor in the same family, and
// an access token minted just before a rotation must keep working. Every
// real termination — logout, admin termination, reuse detection — leaves the
// family with no live row, so its tokens die immediately.
export const assertSessionAlive = async (
  sessionId: string,
  userId: string,
  now: Date,
): Promise<{ familyId: string; mustChangePassword: boolean }> => {
  const session = await prisma.session.findUnique({
    where: { id: sessionId },
    select: { userId: true, familyId: true, user: { select: { isActive: true, mustChangePassword: true } } },
  });
  if (!session || session.userId !== userId || !session.user.isActive) {
    throw new UnauthorizedError('Session is no longer valid');
  }
  const live = await prisma.session.count({
    where: { familyId: session.familyId, revokedAt: null, expiresAt: { gt: now } },
  });
  if (live === 0) {
    throw new UnauthorizedError('Session is no longer valid');
  }
  return { familyId: session.familyId, mustChangePassword: session.user.mustChangePassword };
};

// mfaAt: when this session passed 2FA, or null for a password-only session.
// Only the login/enrollment handlers that actually verified a second factor
// pass a date; assertMfaSatisfied reads it back via the access token claim.
export const createSession = async (
  userId: string,
  meta: SessionMeta,
  mfaAt: Date | null,
  familyId: string = randomUUID(),
): Promise<IssuedSession> => {
  const refreshToken = generateRefreshToken();
  const session = await prisma.session.create({
    data: {
      userId,
      refreshTokenHash: hashRefreshToken(refreshToken),
      familyId,
      ip: meta.ip,
      userAgent: meta.userAgent,
      expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_MS),
      mfaAt,
    },
  });
  return { session, refreshToken };
};

const revokeFamily = (familyId: string): Promise<{ count: number }> =>
  prisma.session.updateMany({
    where: { familyId, revokedAt: null },
    data: { revokedAt: new Date() },
  });

// Explicit logout (§6.1 "Sessions: revocable server-side"): revokes only the
// one session the presented cookie names, not its whole family — unlike
// reuse detection, an intentional logout on one device has no reason to
// sign the user out of a different device's still-valid session.
export const revokeSessionByToken = async (presentedToken: string): Promise<{ sessionId: string; userId: string } | null> => {
  const tokenHash = hashRefreshToken(presentedToken);
  const existing = await prisma.session.findUnique({ where: { refreshTokenHash: tokenHash } });
  if (!existing || existing.revokedAt) {
    return null;
  }
  await prisma.session.update({ where: { id: existing.id }, data: { revokedAt: new Date() } });
  return { sessionId: existing.id, userId: existing.userId };
};

// Rotation with reuse detection (§6.1): each refresh consumes the current
// Session row (revokedAt set) and issues a brand new row in the same
// family. Presenting an already-consumed or unknown token revokes the whole
// family and is reported as reuse — a reused refresh token means a stolen
// token is in play.
export const rotateSession = async (
  presentedToken: string,
  meta: SessionMeta,
): Promise<IssuedSession & { userId: string }> => {
  const tokenHash = hashRefreshToken(presentedToken);
  const existing = await prisma.session.findUnique({ where: { refreshTokenHash: tokenHash } });

  if (!existing) {
    throw new RefreshTokenInvalidError('Unknown refresh token');
  }

  if (existing.revokedAt) {
    await revokeFamily(existing.familyId);
    logWithContext('error', 'refresh token reuse detected — family revoked', {
      familyId: existing.familyId,
      userId: existing.userId,
      sessionId: existing.id,
    });
    // §14.1 "refresh-token reuse detections" — a reused refresh token means
    // a stolen token is in play; this is exactly what the security screen
    // exists to surface.
    await writeSecurityEvent({
      eventType: 'SESSION_REVOKED',
      userId: existing.userId,
      entityType: 'Session',
      entityId: existing.familyId,
      ip: meta.ip,
      userAgent: meta.userAgent,
      note: 'refresh_token_reuse',
    });
    throw new RefreshTokenReuseError('Refresh token reuse detected');
  }

  if (existing.expiresAt < new Date()) {
    throw new RefreshTokenInvalidError('Refresh token expired');
  }

  // Atomic compare-and-swap: only the first concurrent request to claim this
  // row succeeds; a loser treats it as reuse rather than silently retrying.
  const claim = await prisma.session.updateMany({
    where: { id: existing.id, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  if (claim.count === 0) {
    await revokeFamily(existing.familyId);
    logWithContext('error', 'refresh token reuse detected (race) — family revoked', {
      familyId: existing.familyId,
      userId: existing.userId,
      sessionId: existing.id,
    });
    await writeSecurityEvent({
      eventType: 'SESSION_REVOKED',
      userId: existing.userId,
      entityType: 'Session',
      entityId: existing.familyId,
      ip: meta.ip,
      userAgent: meta.userAgent,
      note: 'refresh_token_reuse_race',
    });
    throw new RefreshTokenReuseError('Refresh token reuse detected');
  }

  // mfaAt carries over: rotation proves possession of the refresh token,
  // not of a second factor, so it can keep but never grant MFA status.
  const { session, refreshToken } = await createSession(existing.userId, meta, existing.mfaAt, existing.familyId);
  if (existing.stepUpAt) {
    await prisma.session.update({ where: { id: session.id }, data: { stepUpAt: existing.stepUpAt } });
    session.stepUpAt = existing.stepUpAt;
  }

  return { session, refreshToken, userId: existing.userId };
};
