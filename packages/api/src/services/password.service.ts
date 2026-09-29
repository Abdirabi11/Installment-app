import { prisma } from '../db.js';
import type { TraceContext } from '../middlewares/traceContext.js';
import { disconnectSessionFamily } from '../realtime/emitter.js';
import { DomainError, UnauthorizedError } from '../security/errors.js';
import { hashPassword, verifyPassword } from '../security/password.js';
import { writeAuditLog, writeSecurityEvent } from './audit.service.js';
import { lockUserSessions } from './session.service.js';

type Meta = { ip: string | null; userAgent: string | null };

// Self-service password change (§6.1). Also the only way out of an
// administrator-issued temporary password (User.mustChangePassword).
//
// Wrong current password is a 422 (CURRENT_PASSWORD_INCORRECT), not a 401:
// a 401 would make the web client treat the whole session as expired and
// sign the user out for a typo. It is still recorded as a failed
// authentication attempt, and the route is rate-limited per user.
export const changePassword = async (
  userId: string,
  currentSessionId: string,
  currentPassword: string,
  newPassword: string,
  now: Date,
  trace: TraceContext | undefined,
  meta: Meta,
): Promise<{ otherSessionsRevoked: number }> => {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || !user.isActive) {
    throw new UnauthorizedError('Invalid credentials');
  }

  if (!(await verifyPassword(user.passwordHash, currentPassword))) {
    await writeSecurityEvent({
      eventType: 'LOGIN_FAILED',
      userId,
      entityType: 'User',
      entityId: userId,
      ip: meta.ip,
      userAgent: meta.userAgent,
      note: 'password_change_wrong_current',
    });
    throw new DomainError('CURRENT_PASSWORD_INCORRECT', 'Current password is incorrect');
  }
  // changePasswordSchema already refuses newPassword === currentPassword;
  // restated here so the service holds the rule without relying on the route.
  if (newPassword === currentPassword) {
    throw new DomainError('PASSWORD_UNCHANGED', 'New password must differ from the current one');
  }
  const emailName = user.email.split('@')[0]?.toLowerCase() ?? '';
  if (emailName.length >= 4 && newPassword.toLowerCase().includes(emailName)) {
    throw new DomainError('PASSWORD_CONTAINS_EMAIL', 'Password must not contain your email name');
  }

  const passwordHash = await hashPassword(newPassword);

  const { revokedFamilies, revokedCount } = await prisma.$transaction(async (tx) => {
    await lockUserSessions(tx, userId);
    const current = await tx.session.findUniqueOrThrow({ where: { id: currentSessionId }, select: { familyId: true } });
    // Every other session ends: if the password was compromised, whoever
    // used it must not keep a session past the change. This one stays.
    const others = await tx.session.findMany({
      where: { userId, revokedAt: null, NOT: { familyId: current.familyId } },
      select: { familyId: true },
    });
    const revoked = await tx.session.updateMany({
      where: { userId, revokedAt: null, NOT: { familyId: current.familyId } },
      data: { revokedAt: now },
    });

    await tx.user.update({
      where: { id: userId },
      data: { passwordHash, mustChangePassword: false, passwordChangedAt: now },
    });

    await writeAuditLog(tx, trace, {
      userId,
      action: 'auth.password_changed',
      entityType: 'User',
      entityId: userId,
      oldValue: { mustChangePassword: user.mustChangePassword },
      newValue: { mustChangePassword: false, otherSessionsRevoked: revoked.count },
      ip: meta.ip,
      userAgent: meta.userAgent,
      ...(user.mustChangePassword ? { note: 'replaced administrator-issued temporary password' } : {}),
    });

    return { revokedFamilies: [...new Set(others.map((o) => o.familyId))], revokedCount: revoked.count };
  });

  for (const familyId of revokedFamilies) {
    disconnectSessionFamily(familyId);
  }
  return { otherSessionsRevoked: revokedCount };
};
