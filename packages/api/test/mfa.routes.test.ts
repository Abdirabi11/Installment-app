import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';

import type { PrismaClient, Role as RoleType } from '@prisma/client';
import { importPKCS8, SignJWT } from 'jose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// §6.1 2FA enforcement, end to end through the real app (auth routes, auth
// middleware, RBAC, Socket.IO handshake) against live Postgres and Redis.
// The question every test here answers: is there any path by which a
// mandatory-MFA role (ACCOUNTING / GENERAL_MANAGER / SYSTEM_ADMIN) acts with
// a password alone?
const envPath = fileURLToPath(new URL('../.env', import.meta.url));
const match = /^DATABASE_URL="?(.*?)"?$/m.exec(readFileSync(envPath, 'utf-8'));
if (!match?.[1]) {
  throw new Error('mfa.routes.test.ts requires a real DATABASE_URL in packages/api/.env to run against');
}
process.env['DATABASE_URL'] = process.env['TEST_DATABASE_URL'] ?? match[1]; // TEST_DATABASE_URL: run against a separate test database

const PASSWORD = 'Correct-Horse-Battery-9';
const TAG = `MFA-${Date.now()}`;

let prisma: PrismaClient;
let Role: typeof RoleType;
let server: Server;
let baseUrl: string;
let closeAll: () => Promise<void>;
let resetAuthRateLimits: () => Promise<void>;
let generateTotpCode: typeof import('../src/security/totp.js').generateTotpCode;
let encrypt: typeof import('../src/security/encryption.js').encrypt;
let createSession: typeof import('../src/services/session.service.js').createSession;
let signAccessToken: typeof import('../src/security/jwt.js').signAccessToken;

let branch: { id: string };
const userIds: string[] = [];

type Json = Record<string, unknown> & { error?: { code: string } };
type Res = { status: number; body: Json; setCookie: string | null };

const call = async (method: 'GET' | 'POST', path: string, opts: { body?: unknown; token?: string; cookie?: string } = {}): Promise<Res> => {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
      ...(opts.cookie ? { cookie: opts.cookie } : {}),
    },
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : {}) as Json, setCookie: res.headers.get('set-cookie') };
};

const makeUser = async (role: RoleType, name: string, totpSecret?: string): Promise<{ id: string; email: string }> => {
  const { hashPassword } = await import('../src/security/password.js');
  const email = `${TAG.toLowerCase()}-${name}@example.com`;
  const user = await prisma.user.create({
    data: {
      email,
      passwordHash: await hashPassword(PASSWORD),
      fullName: `${TAG} ${name}`,
      role,
      branchId: role === Role.COLLECTION_AGENT || role === Role.BRANCH_MANAGER ? branch.id : null,
      ...(totpSecret ? { totpSecret: encrypt(totpSecret), totpEnabled: true } : {}),
    },
  });
  userIds.push(user.id);
  return { id: user.id, email };
};

const login = (email: string): Promise<Res> => call('POST', '/auth/login', { body: { email, password: PASSWORD } });

// A token with no `mfa` claim at all — exactly what a session minted by the
// password-only login that existed before enforcement would carry.
const legacyAccessToken = async (user: { id: string }, role: RoleType, sessionId: string): Promise<string> => {
  const key = await importPKCS8(process.env['JWT_ACCESS_PRIVATE_KEY'] as string, 'RS256');
  return new SignJWT({ role, branchId: null, sessionId })
    .setProtectedHeader({ alg: 'RS256' })
    .setSubject(user.id)
    .setIssuedAt()
    .setExpirationTime('15m')
    .sign(key);
};

// Socket.IO over the long-polling transport: open, send the CONNECT packet
// with the token, read the reply — "40…" connected, "44…" refused.
const socketHandshake = async (token: string): Promise<'connected' | 'refused'> => {
  const open = await fetch(`${baseUrl}/socket.io/?EIO=4&transport=polling`);
  const sid = (JSON.parse((await open.text()).slice(1)) as { sid: string }).sid;
  const url = `${baseUrl}/socket.io/?EIO=4&transport=polling&sid=${sid}`;
  await fetch(url, { method: 'POST', body: `40${JSON.stringify({ token })}`, headers: { 'content-type': 'text/plain' } });
  const reply = await (await fetch(url)).text();
  if (reply.startsWith('40')) return 'connected';
  if (reply.startsWith('44')) return 'refused';
  throw new Error(`unexpected socket.io reply: ${reply}`);
};

const securityEvents = (userId: string, action: string) => prisma.auditLog.count({ where: { userId, action } });

beforeAll(async () => {
  ({ prisma } = await import('../src/db.js'));
  ({ Role } = await import('@prisma/client'));
  ({ generateTotpCode } = await import('../src/security/totp.js'));
  ({ encrypt } = await import('../src/security/encryption.js'));
  ({ createSession } = await import('../src/services/session.service.js'));
  ({ signAccessToken } = await import('../src/security/jwt.js'));
  const { createApp } = await import('../src/app.js');
  const { initSocketServer } = await import('../src/realtime/socket.js');
  const { redis } = await import('../src/redis.js');

  // The auth routes share a 5-per-15-min per-IP budget and every request
  // here comes from 127.0.0.1; clear this suite's auth limiter counters
  // before each test so they measure the auth logic, not the limiter.
  resetAuthRateLimits = async () => {
    const keys = await redis.keys('rl:auth-*');
    if (keys.length > 0) await redis.del(...keys);
  };

  server = createApp().listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const sockets = initSocketServer(server);
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  closeAll = async () => {
    await sockets.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await redis.quit();
  };

  branch = await prisma.branch.create({ data: { code: `${TAG}-B`, name: `${TAG} Branch` } });
}, 60_000);

beforeEach(async () => {
  await resetAuthRateLimits();
});

afterAll(async () => {
  await prisma.recoveryCode.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.session.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await prisma.branch.deleteMany({ where: { id: branch.id } });
  await resetAuthRateLimits();
  await closeAll();
  await prisma.$disconnect();
}, 60_000);

describe('mandatory-MFA roles without TOTP: a password yields no session', () => {
  it.each(['SYSTEM_ADMIN', 'ACCOUNTING', 'GENERAL_MANAGER'] as const)(
    '%s: correct password → enrollment token only — no access token, no refresh cookie, no session row',
    async (role) => {
      const user = await makeUser(Role[role], `nototp-${role.toLowerCase()}`);
      const res = await login(user.email);

      expect(res.status).toBe(200);
      expect(res.body['enrollmentRequired']).toBe(true);
      expect(typeof res.body['enrollmentToken']).toBe('string');
      expect(res.body['accessToken']).toBeUndefined();
      expect(res.setCookie).toBeNull();
      expect(await prisma.session.count({ where: { userId: user.id } })).toBe(0);
    },
  );

  it('the enrollment token and the MFA challenge token are refused as access tokens', async () => {
    const admin = await makeUser(Role.SYSTEM_ADMIN, 'token-confusion');
    const { enrollmentToken } = (await login(admin.email)).body as { enrollmentToken: string };
    expect((await call('GET', '/admin/audit-logs', { token: enrollmentToken })).status).toBe(401);

    const gm = await makeUser(Role.GENERAL_MANAGER, 'challenge-confusion', 'JBSWY3DPEHPK3PXP');
    const { mfaToken } = (await login(gm.email)).body as { mfaToken: string };
    expect((await call('GET', '/files', { token: mfaToken })).status).toBe(401);
  });
});

describe('password-only sessions of mandatory-MFA roles are dead on every surface', () => {
  it.each([
    ['SYSTEM_ADMIN', '/admin/audit-logs'],
    ['ACCOUNTING', '/files'],
    ['GENERAL_MANAGER', '/dashboard'],
  ] as const)('%s: a token without the mfa claim gets 403 MFA_REQUIRED on %s, and it is audited', async (role, path) => {
    const user = await makeUser(Role[role], `legacy-${role.toLowerCase()}`);
    const { session } = await createSession(user.id, { ip: null, userAgent: null }, null);

    for (const token of [
      await legacyAccessToken(user, Role[role], session.id), // pre-enforcement token: no claim
      await signAccessToken({ sub: user.id, role: Role[role], branchId: null, sessionId: session.id, mfa: false }),
    ]) {
      const res = await call('GET', path, { token });
      expect(res.status).toBe(403);
      expect(res.body.error?.code).toBe('MFA_REQUIRED');
    }
    expect(await securityEvents(user.id, 'authz.permission_denied')).toBeGreaterThanOrEqual(2);
  });

  it('a password-only session cannot refresh into a usable token', async () => {
    const admin = await makeUser(Role.SYSTEM_ADMIN, 'legacy-refresh');
    const { refreshToken } = await createSession(admin.id, { ip: null, userAgent: null }, null);
    const res = await call('POST', '/auth/refresh', { cookie: `refresh_token=${refreshToken}` });
    expect(res.status).toBe(403);
    expect(res.body.error?.code).toBe('MFA_REQUIRED');
    expect(res.body['accessToken']).toBeUndefined();
  });

  it('the Socket.IO handshake refuses a password-only admin token but accepts an MFA-verified one', async () => {
    const admin = await makeUser(Role.SYSTEM_ADMIN, 'socket');
    const { session } = await createSession(admin.id, { ip: null, userAgent: null }, null);
    expect(await socketHandshake(await legacyAccessToken(admin, Role.SYSTEM_ADMIN, session.id))).toBe('refused');
    expect(
      await socketHandshake(
        await signAccessToken({ sub: admin.id, role: Role.SYSTEM_ADMIN, branchId: null, sessionId: session.id, mfa: true }),
      ),
    ).toBe('connected');
  });
});

describe('forced enrollment at login', () => {
  it('admin enrolls: wrong code refused and audited; right code enables TOTP, issues 10 hashed recovery codes and an MFA session', async () => {
    const admin = await makeUser(Role.SYSTEM_ADMIN, 'enroll');
    const { enrollmentToken } = (await login(admin.email)).body as { enrollmentToken: string };

    const start = await call('POST', '/auth/login/enroll/start', { body: { enrollmentToken } });
    expect(start.status).toBe(200);
    const secret = start.body['secret'] as string;
    expect(start.body['otpauthUrl']).toMatch(/^otpauth:\/\/totp\//);

    const wrong = await call('POST', '/auth/login/enroll/verify', { body: { enrollmentToken, code: '000000' } });
    expect(wrong.status).toBe(401);
    expect(await securityEvents(admin.id, 'auth.mfa_enrollment_failed')).toBe(1);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: admin.id } })).totpEnabled).toBe(false);

    const ok = await call('POST', '/auth/login/enroll/verify', { body: { enrollmentToken, code: generateTotpCode(secret) } });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.setCookie).toMatch(/refresh_token=/);
    const recoveryCodes = ok.body['recoveryCodes'] as string[];
    expect(recoveryCodes).toHaveLength(10);
    expect(new Set(recoveryCodes).size).toBe(10);
    for (const c of recoveryCodes) expect(c).toMatch(/^[A-Z2-7]{4}-[A-Z2-7]{4}-[A-Z2-7]{4}-[A-Z2-7]{4}$/);

    // Stored hashed only — no stored value equals any plaintext code.
    const stored = await prisma.recoveryCode.findMany({ where: { userId: admin.id } });
    expect(stored).toHaveLength(10);
    const plain = new Set(recoveryCodes.flatMap((c) => [c, c.replace(/-/g, '')]));
    for (const row of stored) expect(plain.has(row.codeHash)).toBe(false);

    expect((await prisma.user.findUniqueOrThrow({ where: { id: admin.id } })).totpEnabled).toBe(true);
    expect(await securityEvents(admin.id, 'auth.totp_enrolled')).toBe(1);

    // The new session is MFA-verified and the token works.
    const audit = await call('GET', '/admin/audit-logs', { token: ok.body['accessToken'] as string });
    expect(audit.status, JSON.stringify(audit.body)).toBe(200);
  });

  it('once enrolled, a password gets a TOTP challenge — never another enrollment token — and the secret cannot be swapped', async () => {
    const secret = 'KVKFKRCPNZQUYMLXOVYDSQKJKZDTSRLD';
    const admin = await makeUser(Role.SYSTEM_ADMIN, 'enrolled', secret);

    const res = await login(admin.email);
    expect(res.body['mfaRequired']).toBe(true);
    expect(res.body['enrollmentToken']).toBeUndefined();

    const signedIn = await call('POST', '/auth/login/totp', { body: { mfaToken: res.body['mfaToken'], code: generateTotpCode(secret) } });
    expect(signedIn.status).toBe(200);
    const swap = await call('POST', '/auth/totp/enroll/start', { token: signedIn.body['accessToken'] as string });
    expect(swap.status).toBe(422);
    expect(swap.body.error?.code).toBe('TOTP_ALREADY_ENABLED');
  });
});

describe('TOTP challenge and step-up', () => {
  it('wrong code refused; right code signs in; the same code cannot be replayed', async () => {
    const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
    const gm = await makeUser(Role.GENERAL_MANAGER, 'challenge', secret);

    const first = (await login(gm.email)).body['mfaToken'] as string;
    expect((await call('POST', '/auth/login/totp', { body: { mfaToken: first, code: '000000' } })).status).toBe(401);

    const code = generateTotpCode(secret);
    const ok = await call('POST', '/auth/login/totp', { body: { mfaToken: first, code } });
    expect(ok.status).toBe(200);
    expect((await call('GET', '/dashboard', { token: ok.body['accessToken'] as string })).status).toBe(200);

    const second = (await login(gm.email)).body['mfaToken'] as string;
    const replay = await call('POST', '/auth/login/totp', { body: { mfaToken: second, code } });
    expect(replay.status).toBe(401);
  });

  it('step-up needs a fresh, valid, unreplayed TOTP code', async () => {
    const secret = 'MFRGGZDFMZTWQ2LKNNWG23TPOBYXE43U';
    const gm = await makeUser(Role.GENERAL_MANAGER, 'stepup', secret);
    const mfaToken = (await login(gm.email)).body['mfaToken'] as string;
    const token = (await call('POST', '/auth/login/totp', { body: { mfaToken, code: generateTotpCode(secret) } })).body[
      'accessToken'
    ] as string;

    expect((await call('POST', '/auth/step-up', { token, body: { code: '000000' } })).status).toBe(401);
    expect(await securityEvents(gm.id, 'auth.step_up_failed')).toBe(1);

    // The login consumed the current time step; the next step's code (inside
    // the ±1 window) is fresh — and then spent.
    const next = generateTotpCode(secret, Date.now() + 30_000);
    expect((await call('POST', '/auth/step-up', { token, body: { code: next } })).status).toBe(200);
    expect((await call('POST', '/auth/step-up', { token, body: { code: next } })).status).toBe(401);
  });
});

describe('recovery codes', () => {
  it('a recovery code signs in once (any case, with or without dashes), is audited, and is then spent', async () => {
    const admin = await makeUser(Role.SYSTEM_ADMIN, 'recovery');
    const { enrollmentToken } = (await login(admin.email)).body as { enrollmentToken: string };
    const { secret } = (await call('POST', '/auth/login/enroll/start', { body: { enrollmentToken } })).body as { secret: string };
    const { recoveryCodes } = (
      await call('POST', '/auth/login/enroll/verify', { body: { enrollmentToken, code: generateTotpCode(secret) } })
    ).body as { recoveryCodes: string[] };
    const code = recoveryCodes[0] as string;
    await resetAuthRateLimits();

    const mfaToken = (await login(admin.email)).body['mfaToken'] as string;
    const used = await call('POST', '/auth/login/recovery-code', {
      body: { mfaToken, recoveryCode: code.replace(/-/g, '').toLowerCase() },
    });
    expect(used.status, JSON.stringify(used.body)).toBe(200);
    expect(used.body['recoveryCodesRemaining']).toBe(9);
    expect((await call('GET', '/admin/audit-logs', { token: used.body['accessToken'] as string })).status).toBe(200);
    expect(await securityEvents(admin.id, 'auth.recovery_code_used')).toBe(1);

    const again = (await login(admin.email)).body['mfaToken'] as string;
    expect((await call('POST', '/auth/login/recovery-code', { body: { mfaToken: again, recoveryCode: code } })).status).toBe(401);
  });

  it("another user's recovery code is useless", async () => {
    const owner = await makeUser(Role.SYSTEM_ADMIN, 'recovery-owner');
    const { enrollmentToken } = (await login(owner.email)).body as { enrollmentToken: string };
    const { secret } = (await call('POST', '/auth/login/enroll/start', { body: { enrollmentToken } })).body as { secret: string };
    const { recoveryCodes } = (
      await call('POST', '/auth/login/enroll/verify', { body: { enrollmentToken, code: generateTotpCode(secret) } })
    ).body as { recoveryCodes: string[] };
    await resetAuthRateLimits();

    const victim = await makeUser(Role.SYSTEM_ADMIN, 'recovery-victim', 'ONSWG4TFOQYTEMZUGU3DOOBZ');
    const mfaToken = (await login(victim.email)).body['mfaToken'] as string;
    const res = await call('POST', '/auth/login/recovery-code', { body: { mfaToken, recoveryCode: recoveryCodes[0] } });
    expect(res.status).toBe(401);
  });
});

describe('optional-MFA roles', () => {
  it('an agent without TOTP still signs in with a password, and can opt in — after which login is challenged', async () => {
    const agent = await makeUser(Role.COLLECTION_AGENT, 'optin');
    const res = await login(agent.email);
    expect(res.status).toBe(200);
    const token = res.body['accessToken'] as string;
    expect((await call('GET', '/files', { token })).status).toBe(200);

    const { secret } = (await call('POST', '/auth/totp/enroll/start', { token })).body as { secret: string };
    const verified = await call('POST', '/auth/totp/enroll/verify', { token, body: { code: generateTotpCode(secret) } });
    expect(verified.status, JSON.stringify(verified.body)).toBe(200);
    expect(verified.body['recoveryCodes']).toHaveLength(10);

    const after = await login(agent.email);
    expect(after.body['mfaRequired']).toBe(true);
    expect(after.body['accessToken']).toBeUndefined();
  });

  it('a branch manager with TOTP enabled is challenged at login too', async () => {
    const manager = await makeUser(Role.BRANCH_MANAGER, 'bm', 'NBSWY3DPEB3W64TMMQQQ2222');
    const res = await login(manager.email);
    expect(res.body['mfaRequired']).toBe(true);
    expect(res.body['accessToken']).toBeUndefined();
  });
});
