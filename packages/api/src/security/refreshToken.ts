import { createHash, randomBytes } from 'node:crypto';

const TOKEN_BYTES = 32;

// Opaque, high-entropy token — the client only ever sees this value.
export const generateRefreshToken = (): string => randomBytes(TOKEN_BYTES).toString('base64url');

// Stored hashed in Postgres (Session.refreshTokenHash) — §6.1. SHA-256 is
// sufficient here because the input already carries 256 bits of entropy;
// this is a lookup key, not a password.
export const hashRefreshToken = (token: string): string => createHash('sha256').update(token).digest('hex');
