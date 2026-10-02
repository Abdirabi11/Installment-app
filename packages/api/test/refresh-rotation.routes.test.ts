import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';

import type { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// §6.1 refresh-token rotation, reuse detection and the rotation grace
// window — through the real /auth/refresh route and, for the exact
// boundaries, the service with an injected clock. The two failure modes
// guarded against: a reload during an in-flight refresh signing the user
// out (false theft alarm), and the grace window letting a real thief in.
const envPath = fileURLToPath(new URL('../.env', import.meta.url));
const match = /^DATABASE_URL="?(.*?)"?$/m.exec(readFileSync(envPath, 'utf-8'));
if (!match?.[1]) {
  throw new Error('refresh-rotation.routes.test.ts requires a real DATABASE_URL in packages/api/.env to run against');
}
process.env['DATABASE_URL'] = process.env['TEST_DATABASE_URL'] ?? match[1]; // TEST_DATABASE_URL: run against a separate test database

const TAG = `ROT-${Date.now()}`;
const BROWSER = 'Mozilla/5.0 rotation-test-browser';

let prisma: PrismaClient;
let server: Server;
let baseUrl: string;
let closeAll: () => Promise<void>;
let resetRateLimits: () => Promise<void>;
let session: typeof import('../src/services/session.service.js');
let userId: string;

type Res = { status: number; cookie: string | null; accessToken: string | null };

const refresh = async (cookie: string, userAgent = BROWSER): Promise<Res> => {
  const res = await fetch(`${baseUrl}/auth/refresh`, { method: 'POST', headers: { 'user-agent': userAgent, cookie } });
  const body = (await res.json().catch(() => ({}))) as { accessToken?: string };
  const setCookie = res.headers.get('set-cookie');
  const cookiePair = setCookie?.split(';')[0] ?? null;
  return { status: res.status, cookie: cookiePair && !cookiePair.endsWith('=') ? cookiePair : null, accessToken: body.accessToken ?? null };
};

const authed = async (token: string): Promise<number> =>
  (await fetch(`${baseUrl}/files`, { headers: { 'user-agent': BROWSER, authorization: `Bearer ${token}` } })).status;

// A fresh signed-in session; returns its refresh cookie and family.
const signIn = async (): Promise<{ cookie: string; familyId: string; token: string }> => {
  const issued = await session.createSession(userId, { ip: '127.0.0.1', userAgent: BROWSER }, null);
  return { cookie: `refresh_token=${issued.refreshToken}`, familyId: issued.session.familyId, token: issued.refreshToken };
};

const liveRows = (familyId: string) => prisma.session.count({ where: { familyId, revokedAt: null } });
const reuseAlerts = (familyId: string) => prisma.auditLog.count({ where: { entityId: familyId, note: { startsWith: 'refresh_token_reuse' } } });

beforeAll(async () => {
  ({ prisma } = await import('../src/db.js'));
  session = await import('../src/services/session.service.js');
  const { createApp } = await import('../src/app.js');
  const { closeEmitter } = await import('../src/realtime/emitter.js');
  const { redis } = await import('../src/redis.js');
  resetRateLimits = async () => {
    const keys = await redis.keys('rl:*');
    if (keys.length > 0) await redis.del(...keys);
  };
  server = createApp().listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  closeAll = async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await closeEmitter();
    await redis.quit();
  };
  const branch = await prisma.branch.create({ data: { code: `${TAG}-B`, name: `${TAG} Branch` } });
  const user = await prisma.user.create({
    data: { email: `${TAG.toLowerCase()}@example.com`, passwordHash: 'x', fullName: `${TAG} Agent`, role: 'COLLECTION_AGENT', branchId: branch.id },
  });
  userId = user.id;
}, 60_000);

beforeEach(async () => {
  await resetRateLimits();
});

afterAll(async () => {
  await prisma.session.deleteMany({ where: { userId } });
  await prisma.user.delete({ where: { id: userId } });
  await prisma.branch.deleteMany({ where: { code: `${TAG}-B` } });
  await closeAll();
}, 60_000);

describe('refresh rotation grace window (route)', () => {
  it('a reload during an in-flight refresh re-presents the consumed token: same browser → a new session, nobody is signed out', async () => {
    const { cookie, familyId } = await signIn();
    const first = await refresh(cookie); // the refresh whose response the reload discarded
    expect(first.status).toBe(200);
    const again = await refresh(cookie); // the reload, still holding the old cookie
    expect(again.status).toBe(200);
    expect(again.cookie).not.toBeNull();
    expect(again.cookie).not.toBe(first.cookie);

    // Whichever cookie the browser kept, it keeps working.
    for (const kept of [first, again]) {
      expect(await authed(kept.accessToken as string)).toBe(200);
      expect((await refresh(kept.cookie as string)).status).toBe(200);
    }
    expect(await reuseAlerts(familyId)).toBe(0);
    expect(await liveRows(familyId)).toBeGreaterThan(0);
  });

  it('two tabs refreshing with the same token at the same instant both get a session', async () => {
    const { cookie, familyId } = await signIn();
    const [a, b] = await Promise.all([refresh(cookie), refresh(cookie)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(await reuseAlerts(familyId)).toBe(0);
  });

  it('the same consumed token from a different browser — even within the window — is theft: family revoked, alert raised', async () => {
    const { cookie, familyId } = await signIn();
    const legit = await refresh(cookie);
    expect(legit.status).toBe(200);
    const thief = await refresh(cookie, 'curl/8.4.0');
    expect(thief.status).toBe(401);
    expect(await liveRows(familyId)).toBe(0);
    expect(await reuseAlerts(familyId)).toBe(1);
    // The victim's session is ended too (their next refresh is reported as
    // well — that is the point of revoking the family).
    expect((await refresh(legit.cookie as string)).status).toBe(401);
    expect(await authed(legit.accessToken as string)).toBe(401);
  });

  it('after the window the consumed token is reuse, even from the same browser', async () => {
    const { cookie, familyId } = await signIn();
    expect((await refresh(cookie)).status).toBe(200);
    await prisma.session.updateMany({
      where: { familyId, rotatedAt: { not: null } },
      data: { rotatedAt: new Date(Date.now() - session.ROTATION_GRACE_MS - 1_000) },
    });
    expect((await refresh(cookie)).status).toBe(401);
    expect(await liveRows(familyId)).toBe(0);
    expect(await reuseAlerts(familyId)).toBe(1);
  });

  it('logout after a reload ends the whole login, grace sibling included', async () => {
    const { cookie, familyId } = await signIn();
    const first = await refresh(cookie);
    const sibling = await refresh(cookie); // grace sibling — two live rows
    expect(await liveRows(familyId)).toBe(2);
    const logout = await fetch(`${baseUrl}/auth/logout`, { method: 'POST', headers: { 'user-agent': BROWSER, cookie: sibling.cookie as string } });
    expect(logout.status).toBe(204);
    expect(await liveRows(familyId)).toBe(0);
    expect(await authed(first.accessToken as string)).toBe(401);
    expect((await refresh(first.cookie as string)).status).toBe(401);
  });

  it('a token ended by logout is never forgiven, however soon it comes back', async () => {
    const { cookie, familyId } = await signIn();
    const logout = await fetch(`${baseUrl}/auth/logout`, { method: 'POST', headers: { 'user-agent': BROWSER, cookie } });
    expect(logout.status).toBe(204);
    expect((await refresh(cookie)).status).toBe(401);
    expect(await liveRows(familyId)).toBe(0);
  });
});

describe('rotateSession grace boundaries (service, injected clock)', () => {
  const meta = { ip: '10.0.0.7', userAgent: BROWSER };

  it('accepts at exactly ROTATION_GRACE_MS, refuses one millisecond later', async () => {
    const t0 = new Date();
    const { token } = await signIn();
    await session.rotateSession(token, meta, t0);
    const atEdge = await session.rotateSession(token, meta, new Date(t0.getTime() + session.ROTATION_GRACE_MS));
    expect(atEdge.userId).toBe(userId);

    const other = await signIn();
    await session.rotateSession(other.token, meta, t0);
    await expect(session.rotateSession(other.token, meta, new Date(t0.getTime() + session.ROTATION_GRACE_MS + 1))).rejects.toBeInstanceOf(session.RefreshTokenReuseError);
    expect(await liveRows(other.familyId)).toBe(0);
  });

  it('a burst of ten simultaneous refreshes with one token (lost races included) all succeed in one live family', async () => {
    const { token, familyId } = await signIn();
    const results = await Promise.allSettled(Array.from({ length: 10 }, () => session.rotateSession(token, meta)));
    expect(results.map((r) => r.status)).toEqual(Array(10).fill('fulfilled'));
    expect(await liveRows(familyId)).toBe(10);
    expect(await reuseAlerts(familyId)).toBe(0);
  });

  it('a burst from two different clients cannot both win: the stranger is reported and the family ends', async () => {
    const { token, familyId } = await signIn();
    await session.rotateSession(token, meta);
    const results = await Promise.allSettled([session.rotateSession(token, meta), session.rotateSession(token, { ...meta, userAgent: 'curl/8.4.0' })]);
    expect(results.some((r) => r.status === 'rejected')).toBe(true);
    expect(await liveRows(familyId)).toBe(0);
  });

  it('a different IP with the same browser is refused', async () => {
    const { token, familyId } = await signIn();
    await session.rotateSession(token, meta);
    await expect(session.rotateSession(token, { ...meta, ip: '203.0.113.9' })).rejects.toBeInstanceOf(session.RefreshTokenReuseError);
    expect(await liveRows(familyId)).toBe(0);
  });

  it('a family already ended (admin termination) is not revived by the window', async () => {
    const { token, familyId } = await signIn();
    await session.rotateSession(token, meta);
    await prisma.session.updateMany({ where: { familyId, revokedAt: null }, data: { revokedAt: new Date() } });
    await expect(session.rotateSession(token, meta)).rejects.toBeInstanceOf(session.RefreshTokenReuseError);
    expect(await liveRows(familyId)).toBe(0);
  });

  it('the grace sibling keeps the session’s MFA and step-up state, and grants none it did not have', async () => {
    const mfaAt = new Date(Date.now() - 60_000);
    const stepUpAt = new Date(Date.now() - 30_000);
    const issued = await session.createSession(userId, meta, mfaAt);
    await prisma.session.update({ where: { id: issued.session.id }, data: { stepUpAt } });
    const rotated = await session.rotateSession(issued.refreshToken, meta);
    const sibling = await session.rotateSession(issued.refreshToken, meta);
    for (const s of [rotated.session, sibling.session]) {
      expect(s.mfaAt?.getTime()).toBe(mfaAt.getTime());
      expect(s.stepUpAt?.getTime()).toBe(stepUpAt.getTime());
      expect(s.familyId).toBe(issued.session.familyId);
    }

    const plain = await signIn(); // no MFA
    await session.rotateSession(plain.token, meta);
    const plainSibling = await session.rotateSession(plain.token, meta);
    expect(plainSibling.session.mfaAt).toBeNull();
    expect(plainSibling.session.stepUpAt).toBeNull();
  });

  it('marks rotation separately from revocation', async () => {
    const { token } = await signIn();
    const { hashRefreshToken } = await import('../src/security/refreshToken.js');
    const before = await prisma.session.findUniqueOrThrow({ where: { refreshTokenHash: hashRefreshToken(token) } });
    await session.rotateSession(token, meta);
    const after = await prisma.session.findUniqueOrThrow({ where: { id: before.id } });
    expect(after).toMatchObject({ rotatedByIp: meta.ip, rotatedByUserAgent: meta.userAgent });
    expect(after.rotatedAt).not.toBeNull();
    expect(after.revokedAt).not.toBeNull();
  });
});
