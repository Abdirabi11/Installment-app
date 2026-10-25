import { randomBytes } from 'node:crypto';

import argon2 from 'argon2';


const ARGON2ID_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 65536,
  timeCost: 3,
  parallelism: 4,
} as const;

export const hashPassword = (plain: string): Promise<string> => argon2.hash(plain, ARGON2ID_OPTIONS);

export const verifyPassword = (hash: string, plain: string): Promise<boolean> => argon2.verify(hash, plain);








const dummyHash = hashPassword(randomBytes(32).toString('base64url'));
dummyHash.catch(() => undefined); 



export const verifyPasswordAgainstDummy = async (plain: string): Promise<false> => {
  await argon2.verify(await dummyHash, plain);
  return false;
};
