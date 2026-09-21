import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';

import { env } from '../config/env.js';

// AES-256-GCM, key from environment (KMS in production) — §6.2.
// Used for totpSecret and, from Sprint 2, nationalIdEnc/passportEnc/taxNoEnc.
const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;

const decodeKey = (envVarName: 'ENCRYPTION_KEY' | 'BLIND_INDEX_KEY'): Buffer => {
  const key = Buffer.from(env[envVarName], 'base64');
  if (key.length !== 32) {
    throw new Error(`${envVarName} must decode (base64) to exactly 32 bytes`);
  }
  return key;
};

const getKey = (): Buffer => decodeKey('ENCRYPTION_KEY');

export const encrypt = (plaintext: string): string => {
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, getKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return Buffer.concat([iv, authTag, ciphertext]).toString('base64');
};

export const decrypt = (payload: string): string => {
  const raw = Buffer.from(payload, 'base64');
  const iv = raw.subarray(0, IV_LENGTH);
  const authTag = raw.subarray(IV_LENGTH, IV_LENGTH + AUTH_TAG_LENGTH);
  const ciphertext = raw.subarray(IV_LENGTH + AUTH_TAG_LENGTH);
  const decipher = createDecipheriv(ALGORITHM, getKey(), iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
};

// ══════════ Blind index — §6.2 ══════════
// HMAC-SHA256 of the normalised value, keyed separately from ENCRYPTION_KEY
// so a leak of one key doesn't compromise the other property. Deterministic
// by design (same input always produces the same index) — that determinism
// is what makes `WHERE national_id_idx = ?` work as an exact-match lookup
// without ever decrypting the column. Never use this for anything that
// needs semantic/fuzzy search, and never log the raw value that feeds it.
export const normalizeForBlindIndex = (value: string): string => value.trim().replace(/\s+/g, '').toUpperCase();

export const computeBlindIndex = (value: string): string =>
  createHmac('sha256', decodeKey('BLIND_INDEX_KEY')).update(normalizeForBlindIndex(value)).digest('hex');
