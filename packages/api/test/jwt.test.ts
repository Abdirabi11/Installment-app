import './setup-env.js';

import { Role } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { importPKCS8, SignJWT } from 'jose';

import {
  signAccessToken,
  signMfaChallenge,
  signTotpEnrollmentToken,
  TokenInvalidError,
  verifyAccessToken,
  verifyMfaChallenge,
  verifyTotpEnrollmentToken,
} from '../src/security/jwt.js';

const samplePayload = {
  sub: '11111111-1111-4111-8111-111111111111',
  role: Role.COLLECTION_AGENT,
  branchId: '22222222-2222-4222-8222-222222222222',
  sessionId: '33333333-3333-4333-8333-333333333333',
  mfa: true,
};

describe('access token', () => {
  beforeEach(() => {
    vi.useRealTimers();
  });

  it('round-trips a signed payload', async () => {
    const token = await signAccessToken(samplePayload);
    const decoded = await verifyAccessToken(token);
    expect(decoded).toEqual(samplePayload);
  });

  it('rejects a tampered token', async () => {
    const token = await signAccessToken(samplePayload);
    // Flip a character well inside the signature (away from the last
    // base64url group). Base64 packs 3 bytes into 4 chars; the final group
    // is often partial, so its trailing character can encode discarded
    // padding bits — changing it can be a byte-level no-op. A character 10
    // positions from the end is always part of a complete 4-char/3-byte
    // group, so any change there is guaranteed to alter a real signature byte.
    const index = token.length - 10;
    const original = token[index] ?? 'A';
    const replacement = original === 'A' ? 'B' : 'A';
    const tampered = token.slice(0, index) + replacement + token.slice(index + 1);
    await expect(verifyAccessToken(tampered)).rejects.toThrow(TokenInvalidError);
  });

  it('rejects a garbage token', async () => {
    await expect(verifyAccessToken('not-a-jwt')).rejects.toThrow(TokenInvalidError);
  });

  it('rejects an expired token', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const token = await signAccessToken(samplePayload);
    vi.setSystemTime(new Date('2026-01-01T00:16:00Z')); // 16 min later, past 15 min TTL
    await expect(verifyAccessToken(token)).rejects.toThrow(TokenInvalidError);
    vi.useRealTimers();
  });

  it('rejects an alg:none token (algorithm confusion)', async () => {
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const body = Buffer.from(
      JSON.stringify({ sub: samplePayload.sub, role: samplePayload.role, branchId: samplePayload.branchId, sessionId: samplePayload.sessionId }),
    ).toString('base64url');
    const noneToken = `${header}.${body}.`;
    await expect(verifyAccessToken(noneToken)).rejects.toThrow(TokenInvalidError);
  });
});

describe('mfa challenge token', () => {
  it('round-trips and is rejected as an access token', async () => {
    const token = await signMfaChallenge({ sub: samplePayload.sub });
    const decoded = await verifyMfaChallenge(token);
    expect(decoded.sub).toBe(samplePayload.sub);

    await expect(verifyAccessToken(token)).rejects.toThrow(TokenInvalidError);
  });

  it('an access token is rejected as an mfa challenge', async () => {
    const token = await signAccessToken(samplePayload);
    await expect(verifyMfaChallenge(token)).rejects.toThrow(TokenInvalidError);
  });
});

describe('mfa claim', () => {
  it('a token minted before the claim existed decodes as mfa: false', async () => {
    const key = await importPKCS8(process.env['JWT_ACCESS_PRIVATE_KEY'] as string, 'RS256');
    const legacy = await new SignJWT({ role: samplePayload.role, branchId: samplePayload.branchId, sessionId: samplePayload.sessionId })
      .setProtectedHeader({ alg: 'RS256' })
      .setSubject(samplePayload.sub)
      .setExpirationTime('15m')
      .sign(key);
    expect((await verifyAccessToken(legacy)).mfa).toBe(false);
  });

  it('any token carrying a purpose is refused as an access token, even with a full access-token payload', async () => {
    const key = await importPKCS8(process.env['JWT_ACCESS_PRIVATE_KEY'] as string, 'RS256');
    const smuggled = await new SignJWT({ ...samplePayload, purpose: 'mfa_challenge' })
      .setProtectedHeader({ alg: 'RS256' })
      .setSubject(samplePayload.sub)
      .setExpirationTime('15m')
      .sign(key);
    await expect(verifyAccessToken(smuggled)).rejects.toThrow(TokenInvalidError);
  });
});

describe('totp enrollment token', () => {
  it('round-trips, and is refused as an access token and as an mfa challenge', async () => {
    const token = await signTotpEnrollmentToken({ sub: samplePayload.sub });
    expect((await verifyTotpEnrollmentToken(token)).sub).toBe(samplePayload.sub);
    await expect(verifyAccessToken(token)).rejects.toThrow(TokenInvalidError);
    await expect(verifyMfaChallenge(token)).rejects.toThrow(TokenInvalidError);
  });

  it('an mfa challenge token is refused as an enrollment token', async () => {
    const token = await signMfaChallenge({ sub: samplePayload.sub });
    await expect(verifyTotpEnrollmentToken(token)).rejects.toThrow(TokenInvalidError);
  });
});
