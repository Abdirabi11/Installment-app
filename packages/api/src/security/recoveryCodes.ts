import { createHash, randomBytes } from 'node:crypto';

// §6.1 — "Recovery codes hashed, single-use."
export const RECOVERY_CODE_COUNT = 10;

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const CODE_LENGTH = 16; // 16 × 5 bits = 80 bits of entropy

// 10 random bytes = 80 bits, read 5 bits at a time — no modulo bias.
export const generateRecoveryCode = (): string => {
  const bytes = randomBytes(10);
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return out.slice(0, CODE_LENGTH);
};

// Shown to the user as ABCD-EFGH-IJKL-MNOP; recoveryCodeSchema (shared)
// strips dashes/spaces and upper-cases before the code reaches the hash.
export const formatRecoveryCode = (code: string): string => code.match(/.{4}/g)?.join('-') ?? code;

export const normalizeRecoveryCode = (code: string): string => code.replace(/[\s-]/g, '').toUpperCase();

// SHA-256, not Argon2: like Session.refreshTokenHash, the input already
// carries 80 bits of entropy, so this is a lookup key, not a password hash —
// and a deterministic hash lets single-use consumption be one atomic
// `UPDATE ... WHERE codeHash = ? AND usedAt IS NULL` instead of an Argon2
// verify against every unused code.
export const hashRecoveryCode = (code: string): string =>
  createHash('sha256').update(normalizeRecoveryCode(code)).digest('hex');
