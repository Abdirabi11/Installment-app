import { prisma } from '../db.js';
import type { TraceContext } from '../middlewares/traceContext.js';
import { logWithContext } from '../observability/logger.js';
import { redis } from '../redis.js';
import type { AuthContext } from '../security/authContext.js';
import { ForbiddenError, TooManyRequestsError } from '../security/errors.js';
import { verifyPassword } from '../security/password.js';
import { writeSecurityEvent } from './audit.service.js';

// ══════════ Password confirmation for high-risk actions (client, 2026-10) ══════════
// The lighter safeguard that replaced 2FA step-up (removed 2026-10-29): the
// signed-in user re-types their OWN current password. No phone, no codes.
// Checked by requirePasswordConfirmation (middlewares/confirmPassword
// .middleware.ts) after RBAC and before the idempotency claim, so a wrong
// password never reaches the business transaction and the password never
// reaches the idempotency record, validation, handlers, audit rows or logs.

// Every action that asks for it — the label lands in the security event.
export const SENSITIVE_ACTIONS = [
  'collection.cancel',
  'collection.correct',
  'refund.issue',
  'advance.apply',
  'collection.post_offset',
  'file.cancel',
  'permission.grant',
  'permission.grant_missing',
  'permission.revoke',
  'user.role_change',
  'user.password_reset',
  'user.deactivate',
  // Creating a user with "Bu rolün tüm özel yetkilerini ver" ticked: a grant.
  'user.create_with_permissions',
  // Change requests (vade değiştirme, borç azaltma, borç silme): filing one
  // and approving one. Rejecting needs a note, not a password.
  'change_request.create',
  'change_request.approve',
] as const;
export type SensitiveAction = (typeof SENSITIVE_ACTIONS)[number];

// The account tier of §6.4 — 5 per 15 minutes — counted on failures only:
// a correct password, or a business refusal after a correct password, is
// not a guess. Its own Redis counter (not an express-rate-limit store): the
// outcome is known here, not from the response status. Once the limit is
// reached even the correct password is refused until the window ends, so
// a stolen session cannot be used to guess the password.
export const PASSWORD_CONFIRMATION_FAILURES_PER_15_MIN = 5;
const WINDOW_MS = 15 * 60 * 1000;
// Same ceiling as changePasswordSchema's currentPassword: anything longer
// cannot be the password and is not worth an Argon2 verification.
const MAX_PASSWORD_LENGTH = 1024;

export const passwordConfirmationKey = (userId: string): string => `rl:password-confirm:user:${userId}`;

type Meta = { ip: string | null; userAgent: string | null };

export const confirmOwnPassword = async (
  auth: AuthContext,
  supplied: unknown,
  action: SensitiveAction,
  trace: TraceContext | undefined,
  meta: Meta,
): Promise<void> => {
  if (typeof supplied !== 'string' || supplied.length === 0) {
    throw new ForbiddenError('This action must be confirmed with your current password', 'PASSWORD_CONFIRMATION_REQUIRED');
  }

  // Reserve the attempt before verifying, so concurrent guesses cannot all
  // slip under the limit; a correct password gives it back.
  const key = passwordConfirmationKey(auth.userId);
  const attempts = await redis.incr(key);
  const ttl = await redis.pttl(key);
  if (attempts === 1 || ttl < 0) {
    await redis.pexpire(key, WINDOW_MS);
  }
  if (attempts > PASSWORD_CONFIRMATION_FAILURES_PER_15_MIN) {
    const retryAfterSeconds = Math.max(1, Math.ceil((ttl > 0 ? ttl : WINDOW_MS) / 1000));
    throw new TooManyRequestsError('Too many wrong password confirmations; try again later', 'PASSWORD_CONFIRMATION_RATE_LIMITED', retryAfterSeconds);
  }

  const user = await prisma.user.findUnique({ where: { id: auth.userId }, select: { passwordHash: true } });
  const ok = user !== null && supplied.length <= MAX_PASSWORD_LENGTH && (await verifyPassword(user.passwordHash, supplied).catch(() => false));
  if (ok) {
    await redis.decr(key);
    return;
  }

  await writeSecurityEvent({
    eventType: 'PASSWORD_CONFIRMATION_FAILED',
    userId: auth.userId,
    entityType: 'User',
    entityId: auth.userId,
    ip: meta.ip,
    userAgent: meta.userAgent,
    requestId: trace?.requestId ?? null,
    note: `${action} (${attempts}/${PASSWORD_CONFIRMATION_FAILURES_PER_15_MIN})`,
  });
  logWithContext('warn', 'password confirmation failed', { userId: auth.userId, action, attempts });
  throw new ForbiddenError('The password does not match', 'PASSWORD_CONFIRMATION_FAILED');
};
