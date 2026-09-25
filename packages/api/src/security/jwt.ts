import { Role } from '@prisma/client';
import { importPKCS8, importSPKI, jwtVerify, SignJWT, type KeyLike } from 'jose';
import { z } from 'zod';

import { env } from '../config/env.js';

const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
const MFA_CHALLENGE_TTL_SECONDS = 5 * 60;
const TOTP_ENROLLMENT_TTL_SECONDS = 10 * 60;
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
  // Whether the session behind this token passed 2FA (Session.mfaAt) — read
  // by assertMfaSatisfied on every request. Tokens minted before this claim
  // existed decode as false, so they stop working for mandatory-MFA roles.
  mfa: z.boolean().default(false),
});

export type AccessTokenPayload = z.infer<typeof accessTokenPayloadSchema>;

export const signAccessToken = async (payload: AccessTokenPayload): Promise<string> => {
  const key = await getPrivateKey();
  return new SignJWT({ role: payload.role, branchId: payload.branchId, sessionId: payload.sessionId, mfa: payload.mfa })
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
    // Challenge and enrollment tokens share this signing key; they carry a
    // `purpose` and an access token never does. Refuse them explicitly
    // rather than relying on their missing role claim to fail parsing.
    if (payload['purpose'] !== undefined) {
      throw new TokenInvalidError();
    }
    return accessTokenPayloadSchema.parse({
      sub: payload.sub,
      role: payload['role'],
      branchId: payload['branchId'],
      sessionId: payload['sessionId'],
      mfa: payload['mfa'],
    });
  } catch {
    throw new TokenInvalidError();
  }
};

// ══════════ MFA challenge token (5 min, RS256, purpose-scoped) ══════════
// Bridges password verification and TOTP verification during login without
// creating a Session — it can never be used as an access token.

const MFA_PURPOSE = 'mfa_challenge';

const mfaChallengePayloadSchema = z.object({ sub: z.string().uuid() });

export type MfaChallengePayload = z.infer<typeof mfaChallengePayloadSchema>;

export const signMfaChallenge = async (payload: MfaChallengePayload): Promise<string> => {
  const key = await getPrivateKey();
  return new SignJWT({ purpose: MFA_PURPOSE })
    .setProtectedHeader({ alg: ALG })
    .setSubject(payload.sub)
    .setIssuedAt()
    .setExpirationTime(`${MFA_CHALLENGE_TTL_SECONDS}s`)
    .sign(key);
};

export const verifyMfaChallenge = async (token: string): Promise<MfaChallengePayload> => {
  const key = await getPublicKey();
  try {
    const { payload } = await jwtVerify(token, key, { algorithms: [ALG] });
    if (payload['purpose'] !== MFA_PURPOSE) {
      throw new TokenInvalidError();
    }
    return mfaChallengePayloadSchema.parse({ sub: payload.sub });
  } catch {
    throw new TokenInvalidError();
  }
};

// ══════════ TOTP enrollment token (10 min, RS256, purpose-scoped) ══════════
// Issued by /auth/login instead of a session when a mandatory-MFA role has
// no TOTP yet. Its only use is to start and finish enrollment — it is not an
// access token (verifyAccessToken refuses any token with a purpose) and not
// an MFA challenge (different purpose), so a password alone never yields a
// session for these roles.

const TOTP_ENROLLMENT_PURPOSE = 'totp_enrollment';

const totpEnrollmentPayloadSchema = z.object({ sub: z.string().uuid() });

export type TotpEnrollmentPayload = z.infer<typeof totpEnrollmentPayloadSchema>;

export const signTotpEnrollmentToken = async (payload: TotpEnrollmentPayload): Promise<string> => {
  const key = await getPrivateKey();
  return new SignJWT({ purpose: TOTP_ENROLLMENT_PURPOSE })
    .setProtectedHeader({ alg: ALG })
    .setSubject(payload.sub)
    .setIssuedAt()
    .setExpirationTime(`${TOTP_ENROLLMENT_TTL_SECONDS}s`)
    .sign(key);
};

export const verifyTotpEnrollmentToken = async (token: string): Promise<TotpEnrollmentPayload> => {
  const key = await getPublicKey();
  try {
    const { payload } = await jwtVerify(token, key, { algorithms: [ALG] });
    if (payload['purpose'] !== TOTP_ENROLLMENT_PURPOSE) {
      throw new TokenInvalidError();
    }
    return totpEnrollmentPayloadSchema.parse({ sub: payload.sub });
  } catch {
    throw new TokenInvalidError();
  }
};
