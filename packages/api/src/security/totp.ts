import { authenticator } from 'otplib';

const STEP_SECONDS = 30;
authenticator.options = { step: STEP_SECONDS, window: 1 };

export const generateTotpSecret = (): string => authenticator.generateSecret();

export const totpKeyUri = (secret: string, accountEmail: string, issuer = 'TAKSİT TAKİP SİSTEMİ'): string =>
  authenticator.keyuri(accountEmail, issuer, secret);

// Returns the absolute TOTP time step the code matched (current step ± the
// configured window), or null if it matches none. Callers persist the step
// and refuse any code at or before the last accepted one, so a code that
// was seen (shoulder-surfed, phished, logged) cannot be replayed inside its
// ~90 s validity window — plain verify() would accept it again.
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
