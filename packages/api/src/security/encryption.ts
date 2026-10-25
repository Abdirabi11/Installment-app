import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';

import { env } from '../config/env.js';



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








export const normalizeForBlindIndex = (value: string): string => value.trim().replace(/\s+/g, '').toUpperCase();

export const computeBlindIndex = (value: string): string =>
  createHmac('sha256', decodeKey('BLIND_INDEX_KEY')).update(normalizeForBlindIndex(value)).digest('hex');
