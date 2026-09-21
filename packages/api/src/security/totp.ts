import { authenticator } from 'otplib';

authenticator.options = { step: 30, window: 1 };

export const generateTotpSecret = (): string => authenticator.generateSecret();

export const totpKeyUri = (secret: string, accountEmail: string, issuer = 'Alacak Takip'): string =>
  authenticator.keyuri(accountEmail, issuer, secret);

export const verifyTotp = (code: string, secret: string): boolean => {
  try {
    return authenticator.verify({ token: code, secret });
  } catch {
    return false;
  }
};

export const generateTotpCode = (secret: string): string => authenticator.generate(secret);
