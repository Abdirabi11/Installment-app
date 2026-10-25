import { randomUUID } from 'node:crypto';

import type { Prisma, Session } from '@prisma/client';

import { prisma } from '../db.js';
import { logWithContext } from '../observability/logger.js';
import { generateRefreshToken, hashRefreshToken } from '../security/refreshToken.js';
import { UnauthorizedError } from '../security/errors.js';
import { writeSecurityEvent } from './audit.service.js';

const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000; 

export class RefreshTokenInvalidError extends Error {}
export class RefreshTokenReuseError extends Error {}

export type SessionMeta = { ip: string | null; userAgent: string | null };
export type IssuedSession = { session: Session; refreshToken: string };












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







export const lockUserSessions = async (tx: Prisma.TransactionClient, userId: string): Promise<void> => {
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${`sessions:${userId}`}, 0))`;
};

const revokeFamily = (userId: string, familyId: string): Promise<{ count: number }> =>
  prisma.$transaction(async (tx) => {
    await lockUserSessions(tx, userId);
    return tx.session.updateMany({ where: { familyId, revokedAt: null }, data: { revokedAt: new Date() } });
  });





export const revokeSessionByToken = async (presentedToken: string): Promise<{ sessionId: string; userId: string } | null> => {
  const tokenHash = hashRefreshToken(presentedToken);
  const existing = await prisma.session.findUnique({ where: { refreshTokenHash: tokenHash } });
  if (!existing || existing.revokedAt) {
    return null;
  }
  await revokeFamily(existing.userId, existing.familyId);
  return { sessionId: existing.id, userId: existing.userId };
};














export const ROTATION_GRACE_MS = 15_000;

const withinRotationGrace = (row: Session, meta: SessionMeta, now: Date): boolean =>
  row.rotatedAt !== null &&
  now.getTime() - row.rotatedAt.getTime() <= ROTATION_GRACE_MS &&
  row.rotatedByIp === meta.ip &&
  row.rotatedByUserAgent === meta.userAgent;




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
    
    
    const consumed = await prisma.session.findUniqueOrThrow({ where: { id: existing.id } });
    return handleConsumed(consumed, meta, now, 'refresh_token_reuse_race');
  }

  return { session, refreshToken, userId: existing.userId };
};
