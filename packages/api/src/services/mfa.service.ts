import { prisma } from '../db.js';
import type { TraceContext } from '../middlewares/traceContext.js';
import { decrypt, encrypt } from '../security/encryption.js';
import { DomainError, UnauthorizedError } from '../security/errors.js';
import {
  formatRecoveryCode,
  generateRecoveryCode,
  hashRecoveryCode,
  RECOVERY_CODE_COUNT,
} from '../security/recoveryCodes.js';
import { generateTotpSecret, matchTotpStep, totpKeyUri } from '../security/totp.js';
import { writeAuditLog, writeSecurityEvent } from './audit.service.js';

// ══════════ §6.1 TOTP enrollment, verification and recovery codes ══════════
// User.totpSecret holds a *pending* secret between start and verify; it is
// only ever honoured once totpEnabled is true. Every check below reads both,
// never the secret alone.

type Meta = { ip: string | null; userAgent: string | null };

export type TotpEnrollmentStart = { secret: string; otpauthUrl: string };

const loadActiveUser = async (userId: string) => {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || !user.isActive) {
    throw new UnauthorizedError('Invalid credentials');
  }
  return user;
};

// Generates a fresh secret (replacing any earlier pending one) and returns
// it once, for the authenticator app. Refused once TOTP is enabled: an
// attacker holding a session must not be able to swap the secret for their
// own. Resetting an enrolled user's TOTP is an audited admin operation.
export const startTotpEnrollment = async (userId: string): Promise<TotpEnrollmentStart> => {
  const user = await loadActiveUser(userId);
  const secret = generateTotpSecret();
  const updated = await prisma.user.updateMany({
    where: { id: userId, totpEnabled: false },
    data: { totpSecret: encrypt(secret), totpLastStep: null },
  });
  if (updated.count === 0) {
    throw new DomainError('TOTP_ALREADY_ENABLED', 'Two-factor authentication is already enabled for this account');
  }
  return { secret, otpauthUrl: totpKeyUri(secret, user.email) };
};

// Proves the user's authenticator holds the pending secret, then — in one
// transaction — enables TOTP, replaces any unused recovery codes and writes
// the audit row (§14 "2FA events", INV-8). The plaintext codes exist only in
// this return value; only their hashes are stored.
export const completeTotpEnrollment = async (
  userId: string,
  code: string,
  now: Date,
  trace: TraceContext | undefined,
  meta: Meta,
): Promise<{ recoveryCodes: string[] }> => {
  const user = await loadActiveUser(userId);
  if (user.totpEnabled) {
    throw new DomainError('TOTP_ALREADY_ENABLED', 'Two-factor authentication is already enabled for this account');
  }
  if (!user.totpSecret) {
    throw new DomainError('TOTP_ENROLLMENT_NOT_STARTED', 'Start enrollment before verifying a code');
  }

  const step = matchTotpStep(code, decrypt(user.totpSecret), now.getTime());
  if (step === null) {
    await writeSecurityEvent({
      eventType: 'MFA_ENROLLMENT_FAILED',
      userId,
      entityType: 'User',
      entityId: userId,
      ip: meta.ip,
      userAgent: meta.userAgent,
      note: 'invalid_totp',
    });
    throw new UnauthorizedError('Invalid TOTP code');
  }

  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, generateRecoveryCode);

  await prisma.$transaction(async (tx) => {
    // Compare-and-swap on the exact pending secret the code was checked
    // against: a concurrent start (new secret) or verify (already enabled)
    // makes this match nothing, instead of enabling a secret the user's
    // app never saw or issuing a second set of codes.
    const enabled = await tx.user.updateMany({
      where: { id: userId, totpEnabled: false, totpSecret: user.totpSecret },
      data: { totpEnabled: true, totpLastStep: step },
    });
    if (enabled.count === 0) {
      throw new DomainError('TOTP_ENROLLMENT_CONFLICT', 'Enrollment changed while verifying; start again');
    }
    await tx.recoveryCode.deleteMany({ where: { userId, usedAt: null } });
    await tx.recoveryCode.createMany({ data: codes.map((c) => ({ userId, codeHash: hashRecoveryCode(c) })) });
    await writeAuditLog(tx, trace, {
      userId,
      action: 'auth.totp_enrolled',
      entityType: 'User',
      entityId: userId,
      newValue: { totpEnabled: true, recoveryCodesIssued: RECOVERY_CODE_COUNT },
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
  });

  return { recoveryCodes: codes.map(formatRecoveryCode) };
};

// Login-challenge and step-up verification. Accepts a code only for an
// enabled secret, and only if its time step is later than the last accepted
// one — atomically, so two concurrent requests can't both spend one code.
export const verifyTotpForUser = async (userId: string, code: string, now: Date): Promise<boolean> => {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user?.isActive || !user.totpEnabled || !user.totpSecret) {
    return false;
  }
  const step = matchTotpStep(code, decrypt(user.totpSecret), now.getTime());
  if (step === null) {
    return false;
  }
  const accepted = await prisma.user.updateMany({
    where: { id: userId, totpEnabled: true, OR: [{ totpLastStep: null }, { totpLastStep: { lt: step } }] },
    data: { totpLastStep: step },
  });
  return accepted.count === 1;
};

// Single use by construction: the UPDATE only matches a code that is still
// unused, so of two concurrent attempts with the same code exactly one wins.
export const consumeRecoveryCode = async (userId: string, recoveryCode: string, now: Date): Promise<boolean> => {
  const consumed = await prisma.recoveryCode.updateMany({
    where: { userId, codeHash: hashRecoveryCode(recoveryCode), usedAt: null, user: { totpEnabled: true, isActive: true } },
    data: { usedAt: now },
  });
  return consumed.count === 1;
};

export const countUnusedRecoveryCodes = (userId: string): Promise<number> =>
  prisma.recoveryCode.count({ where: { userId, usedAt: null } });
