import { randomUUID } from 'node:crypto';

import type { Prisma, Session } from '@prisma/client';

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

// Every transaction that creates or revokes a user's sessions takes this
// lock first (rotation, grace siblings, logout, reuse revocation, admin
// termination, 2FA reset, password change). Without it a session created
// concurrently with a revocation could commit after the revoking UPDATE
// took its snapshot and survive it — a live session in a family just
// revoked for theft. Per user, so unrelated logins never wait on each other.
export const lockUserSessions = async (tx: Prisma.TransactionClient, userId: string): Promise<void> => {
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${`sessions:${userId}`}, 0))`;
};

const revokeFamily = (userId: string, familyId: string): Promise<{ count: number }> =>
  prisma.$transaction(async (tx) => {
    await lockUserSessions(tx, userId);
    return tx.session.updateMany({ where: { familyId, revokedAt: null }, data: { revokedAt: new Date() } });
  });

// Explicit logout (§6.1 "Sessions: revocable server-side"): ends the login
// the presented cookie belongs to — its whole rotation family, including
// any grace-window siblings, so no stray row keeps it alive. Other devices
// signed in separately are other families and stay signed in.
export const revokeSessionByToken = async (presentedToken: string): Promise<{ sessionId: string; userId: string } | null> => {
  const tokenHash = hashRefreshToken(presentedToken);
  const existing = await prisma.session.findUnique({ where: { refreshTokenHash: tokenHash } });
  if (!existing || existing.revokedAt) {
    return null;
  }
  await revokeFamily(existing.userId, existing.familyId);
  return { sessionId: existing.id, userId: existing.userId };
};

// §6.1 rotation grace window. A full page load spends a refresh, so a
// reload fired while the previous refresh is still in flight presents the
// token that refresh just consumed; before this window that was reported as
// theft and signed the user out everywhere. A consumed token is accepted
// again only if all of these hold, otherwise it is reuse as before:
//   - it was consumed by rotation (not by logout, admin termination or
//     reuse detection) at most ROTATION_GRACE_MS ago;
//   - the request comes from the same client (IP and user agent) as the
//     rotation that consumed it — a thief replaying from elsewhere is still
//     caught, however fast;
//   - the rotation family is still alive (nobody has ended the session).
// It then gets a sibling session in the same family; the successor already
// issued stays valid, since the browser may have kept either cookie.
export const ROTATION_GRACE_MS = 15_000;

const withinRotationGrace = (row: Session, meta: SessionMeta, now: Date): boolean =>
  row.rotatedAt !== null &&
  now.getTime() - row.rotatedAt.getTime() <= ROTATION_GRACE_MS &&
  row.rotatedByIp === meta.ip &&
  row.rotatedByUserAgent === meta.userAgent;

// A new row in `from`'s family carrying its MFA and step-up state: rotation
// proves possession of the refresh token, not of a second factor, so it can
// keep but never grant either.
const successorData = (from: Session, meta: SessionMeta, refreshToken: string) => ({
  userId: from.userId,
  refreshTokenHash: hashRefreshToken(refreshToken),
  familyId: from.familyId,
  ip: meta.ip,
  userAgent: meta.userAgent,
  expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_MS),
  mfaAt: from.mfaAt,
  stepUpAt: from.stepUpAt,
});

const reportReuse = async (existing: Session, meta: SessionMeta, note: string): Promise<never> => {
  await revokeFamily(existing.userId, existing.familyId);
  logWithContext('error', 'refresh token reuse detected — family revoked', {
    familyId: existing.familyId,
    userId: existing.userId,
    sessionId: existing.id,
    note,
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
    note,
  });
  throw new RefreshTokenReuseError('Refresh token reuse detected');
};

// A consumed token came back: the grace window above, or reuse. One
// decision for both the plain case and a lost race, so they cannot drift.
// The liveness check and the sibling insert happen under the user's
// session lock, so a revocation is either fully before (no sibling) or
// fully after (sibling revoked with the rest).
const handleConsumed = async (row: Session, meta: SessionMeta, now: Date, note: string): Promise<IssuedSession & { userId: string }> => {
  if (withinRotationGrace(row, meta, now)) {
    const refreshToken = generateRefreshToken();
    const sibling = await prisma.$transaction(async (tx) => {
      await lockUserSessions(tx, row.userId);
      const alive = await tx.session.count({ where: { familyId: row.familyId, revokedAt: null, expiresAt: { gt: now } } });
      return alive > 0 ? tx.session.create({ data: successorData(row, meta, refreshToken) }) : null;
    });
    if (sibling) {
      logWithContext('warn', 'refresh token presented again within the rotation grace window — sibling session issued', {
        familyId: row.familyId,
        userId: row.userId,
        sessionId: row.id,
      });
      return { session: sibling, refreshToken, userId: row.userId };
    }
  }
  return reportReuse(row, meta, note);
};

// Rotation with reuse detection (§6.1): each refresh consumes the current
// Session row (revokedAt + rotatedAt set) and issues a brand new row in the
// same family. Presenting an already-consumed token outside the grace
// window above revokes the whole family and is reported as reuse — a
// reused refresh token means a stolen token is in play.
export const rotateSession = async (
  presentedToken: string,
  meta: SessionMeta,
  now: Date = new Date(),
): Promise<IssuedSession & { userId: string }> => {
  const tokenHash = hashRefreshToken(presentedToken);
  const existing = await prisma.session.findUnique({ where: { refreshTokenHash: tokenHash } });

  if (!existing) {
    throw new RefreshTokenInvalidError('Unknown refresh token');
  }

  if (existing.revokedAt) {
    return handleConsumed(existing, meta, now, 'refresh_token_reuse');
  }

  if (existing.expiresAt < now) {
    throw new RefreshTokenInvalidError('Refresh token expired');
  }

  // Claim and successor commit together under the user's session lock: a
  // concurrent request for the same token waits, then finds the token
  // consumed and the successor already in place — never a family with no
  // live row, never a successor slipping past a revocation.
  const refreshToken = generateRefreshToken();
  const session = await prisma.$transaction(async (tx) => {
    await lockUserSessions(tx, existing.userId);
    const claim = await tx.session.updateMany({
      where: { id: existing.id, revokedAt: null },
      data: { revokedAt: now, rotatedAt: now, rotatedByIp: meta.ip, rotatedByUserAgent: meta.userAgent },
    });
    if (claim.count === 0) return null;
    return tx.session.create({ data: successorData(existing, meta, refreshToken) });
  });

  if (!session) {
    // Lost the race: another request rotated this token first. Same client
    // within the window (two tabs, a reload) → sibling; anything else → reuse.
    const consumed = await prisma.session.findUniqueOrThrow({ where: { id: existing.id } });
    return handleConsumed(consumed, meta, now, 'refresh_token_reuse_race');
  }

  return { session, refreshToken, userId: existing.userId };
};
