import { Role } from '@prisma/client';
import { importPKCS8, importSPKI, jwtVerify, SignJWT, type KeyLike } from 'jose';
import { z } from 'zod';

import { env } from '../config/env.js';

const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
const ALG = 'RS256';

export class TokenInvalidError extends Error {
  constructor(message = 'Invalid or expired token') {
    super(message);
    this.name = 'TokenInvalidError';
  }
}

let cachedPrivateKey: KeyLike | undefined;
let cachedPublicKey: KeyLike | undefined;

const getPrivateKey = async (): Promise<KeyLike> => {
  cachedPrivateKey ??= await importPKCS8(env.JWT_ACCESS_PRIVATE_KEY.replace(/\\n/g, '\n'), ALG);
  return cachedPrivateKey;
};

const getPublicKey = async (): Promise<KeyLike> => {
  cachedPublicKey ??= await importSPKI(env.JWT_ACCESS_PUBLIC_KEY.replace(/\\n/g, '\n'), ALG);
  return cachedPublicKey;
};

// ══════════ Access token (15 min, RS256) — §6.1 ══════════

const accessTokenPayloadSchema = z.object({
  sub: z.string().uuid(),
  role: z.nativeEnum(Role),
  branchId: z.string().uuid().nullable(),
  sessionId: z.string().uuid(),
});

export type AccessTokenPayload = z.infer<typeof accessTokenPayloadSchema>;

export const signAccessToken = async (payload: AccessTokenPayload): Promise<string> => {
  const key = await getPrivateKey();
  return new SignJWT({ role: payload.role, branchId: payload.branchId, sessionId: payload.sessionId })
    .setProtectedHeader({ alg: ALG })
    .setSubject(payload.sub)
    .setIssuedAt()
    .setExpirationTime(`${ACCESS_TOKEN_TTL_SECONDS}s`)
    .sign(key);
};

export const verifyAccessToken = async (token: string): Promise<AccessTokenPayload> => {
  const key = await getPublicKey();
  try {
    const { payload } = await jwtVerify(token, key, { algorithms: [ALG] });
    return accessTokenPayloadSchema.parse({
      sub: payload.sub,
      role: payload['role'],
      branchId: payload['branchId'],
      sessionId: payload['sessionId'],
    });
  } catch {
    throw new TokenInvalidError();
  }
};
