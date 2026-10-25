import { authenticator } from 'otplib';

const STEP_SECONDS = 30;
authenticator.options = { step: STEP_SECONDS, window: 1 };

export const generateTotpSecret = (): string => authenticator.generateSecret();

export const totpKeyUri = (secret: string, accountEmail: string, issuer = 'TAKSİT TAKİP SİSTEMİ'): string =>
  authenticator.keyuri(accountEmail, issuer, secret);






export const matchTotpStep = (code: string, secret: string, nowMs: number): number | null => {
  try {
    const delta = authenticator.clone({ epoch: nowMs }).checkDelta(code, secret);
    return delta === null ? null : Math.floor(nowMs / 1000 / STEP_SECONDS) + delta;
  } catch {
    return null;
  }
};

export const verifyTotp = (code: string, secret: string): boolean => matchTotpStep(code, secret, Date.now()) !== null;

export const generateTotpCode = (secret: string, nowMs: number = Date.now()): string =>
  authenticator.clone({ epoch: nowMs }).generate(secret);
