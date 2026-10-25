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






type Meta = { ip: string | null; userAgent: string | null };

export type TotpEnrollmentStart = { secret: string; otpauthUrl: string };

const loadActiveUser = async (userId: string) => {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || !user.isActive) {
    throw new UnauthorizedError('Invalid credentials');
  }
  return user;
};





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



export const consumeRecoveryCode = async (userId: string, recoveryCode: string, now: Date): Promise<boolean> => {
  const consumed = await prisma.recoveryCode.updateMany({
    where: { userId, codeHash: hashRecoveryCode(recoveryCode), usedAt: null, user: { totpEnabled: true, isActive: true } },
    data: { usedAt: now },
  });
  return consumed.count === 1;
};

export const countUnusedRecoveryCodes = (userId: string): Promise<number> =>
  prisma.recoveryCode.count({ where: { userId, usedAt: null } });
