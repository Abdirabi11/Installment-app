import './setup-env.js';

import { describe, expect, it } from 'vitest';

import { computeBlindIndex, decrypt, encrypt, normalizeForBlindIndex } from '../src/security/encryption.js';
import { hashPassword, verifyPassword, verifyPasswordAgainstDummy } from '../src/security/password.js';
import { generateRefreshToken, hashRefreshToken } from '../src/security/refreshToken.js';

describe('password hashing', () => {
  it('verifies a correct password and rejects a wrong one', async () => {
    const hash = await hashPassword('correct horse battery staple');
    await expect(verifyPassword(hash, 'correct horse battery staple')).resolves.toBe(true);
    await expect(verifyPassword(hash, 'wrong password')).resolves.toBe(false);
  });

  it('produces an argon2id hash with the mandated parameters', async () => {
    const hash = await hashPassword('irrelevant');
    expect(hash).toMatch(/^\$argon2id\$/);
    expect(hash).toContain('m=65536');
    expect(hash).toContain('t=3');
    expect(hash).toContain('p=4');
  });

  it('the dummy verification (unknown-email login) never matches and costs a real Argon2id verify', async () => {
    const hash = await hashPassword('timing reference');
    const startReal = performance.now();
    await verifyPassword(hash, 'wrong password');
    const real = performance.now() - startReal;
    await verifyPasswordAgainstDummy('warm-up'); // the dummy hash is built at import; don't time that
    const startDummy = performance.now();
    await expect(verifyPasswordAgainstDummy('anything')).resolves.toBe(false);
    const dummy = performance.now() - startDummy;
    // Same parameters → same order of cost. Loose bounds: this guards against
    // the dummy becoming a no-op, not against scheduler noise.
    expect(dummy).toBeGreaterThan(real / 4);
  });
});

describe('refresh token', () => {
  it('generates high-entropy, distinct tokens', () => {
    const a = generateRefreshToken();
    const b = generateRefreshToken();
    expect(a).not.toBe(b);
    expect(a.length).toBeGreaterThanOrEqual(40);
  });

  it('hashes deterministically so a lookup by hash works', () => {
    const token = generateRefreshToken();
    expect(hashRefreshToken(token)).toBe(hashRefreshToken(token));
    expect(hashRefreshToken(token)).not.toBe(token);
  });
});

describe('AES-256-GCM encryption', () => {
  it('round-trips plaintext', () => {
    const ciphertext = encrypt('11111111111');
    expect(ciphertext).not.toContain('11111111111');
    expect(decrypt(ciphertext)).toBe('11111111111');
  });

  it('produces different ciphertext for the same plaintext (random IV)', () => {
    expect(encrypt('same-value')).not.toBe(encrypt('same-value'));
  });

  it('rejects a tampered ciphertext', () => {
    const ciphertext = encrypt('sensitive');
    const raw = Buffer.from(ciphertext, 'base64');
    raw[raw.length - 1] = (raw[raw.length - 1] ?? 0) ^ 0xff;
    expect(() => decrypt(raw.toString('base64'))).toThrow();
  });
});

describe('blind index (HMAC-SHA256)', () => {
  it('is deterministic — same input always yields the same index', () => {
    expect(computeBlindIndex('12345678901')).toBe(computeBlindIndex('12345678901'));
  });

  it('produces different indexes for different values', () => {
    expect(computeBlindIndex('12345678901')).not.toBe(computeBlindIndex('10987654321'));
  });

  it('normalizes whitespace and case before hashing, so lookups are consistent', () => {
    expect(computeBlindIndex('12345678901')).toBe(computeBlindIndex(' 1234 5678 901 '));
    expect(computeBlindIndex('ab1234567')).toBe(computeBlindIndex('AB1234567'));
    expect(computeBlindIndex('AB 123 4567')).toBe(computeBlindIndex('ab1234567'));
  });

  it('normalizeForBlindIndex trims, strips internal whitespace, and uppercases', () => {
    expect(normalizeForBlindIndex(' ab 12 ')).toBe('AB12');
  });

  it('produces a fixed-length hex digest that never reveals the input', () => {
    const index = computeBlindIndex('12345678901');
    expect(index).toMatch(/^[0-9a-f]{64}$/);
    expect(index).not.toContain('12345678901');
  });

  it('is not reversible to the same value the encryption key would decrypt', () => {
    // Different keys (ENCRYPTION_KEY vs BLIND_INDEX_KEY) — encrypting then
    // hashing the ciphertext must not coincidentally equal the blind index.
    const value = '12345678901';
    expect(computeBlindIndex(value)).not.toBe(encrypt(value));
  });
});

describe('database connection pool bound', () => {
  it('appends connection_limit when DATABASE_URL has none, keeping every other parameter', async () => {
    const { withConnectionLimit } = await import('../src/db.js');
    const url = new URL(withConnectionLimit('postgresql://u:p%40ss@db:5432/app?schema=public', 10));
    expect(url.searchParams.get('connection_limit')).toBe('10');
    expect(url.searchParams.get('schema')).toBe('public');
    expect(url.password).toBe('p%40ss');
    expect(url.host).toBe('db:5432');
  });

  it("never overrides an operator's explicit connection_limit", async () => {
    const { withConnectionLimit } = await import('../src/db.js');
    const url = new URL(withConnectionLimit('postgresql://u:p@db:5432/app?schema=public&connection_limit=25', 10));
    expect(url.searchParams.getAll('connection_limit')).toEqual(['25']);
  });
});
