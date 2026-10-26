import { randomBytes } from 'node:crypto';

import argon2 from 'argon2';

// §6.1 — Argon2id, m=65536 (KiB), t=3, p=4. Never bcrypt, never a bare hash.
const ARGON2ID_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 65536,
  timeCost: 3,
  parallelism: 4,
} as const;

export const hashPassword = (plain: string): Promise<string> => argon2.hash(plain, ARGON2ID_OPTIONS);

export const verifyPassword = (hash: string, plain: string): Promise<boolean> => argon2.verify(hash, plain);

// Login timing side-channel: a login for an email that doesn't exist must
// cost the same Argon2id verification as a wrong password, or response time
// alone tells an attacker which emails are registered. The dummy hash is
// built once per process with the SAME parameters as real hashes (a
// hard-coded string would silently drift if ARGON2ID_OPTIONS ever changed),
// from a random secret nobody knows — so it can never match. Started at
// import so the first unknown-email login doesn't also pay for the hash.
const dummyHash = hashPassword(randomBytes(32).toString('base64url'));
dummyHash.catch(() => undefined); // surfaced when awaited below, not as an unhandled rejection

// Runs a full Argon2id verification that always fails. Returns false so call
// sites read the same as a real verifyPassword.
export const verifyPasswordAgainstDummy = async (plain: string): Promise<false> => {
  await argon2.verify(await dummyHash, plain);
  return false;
};
