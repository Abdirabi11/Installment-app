import { createHash, randomBytes } from 'node:crypto';


export const RECOVERY_CODE_COUNT = 10;

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const CODE_LENGTH = 16; 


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



export const formatRecoveryCode = (code: string): string => code.match(/.{4}/g)?.join('-') ?? code;

export const normalizeRecoveryCode = (code: string): string => code.replace(/[\s-]/g, '').toUpperCase();






export const hashRecoveryCode = (code: string): string =>
  createHash('sha256').update(normalizeRecoveryCode(code)).digest('hex');
