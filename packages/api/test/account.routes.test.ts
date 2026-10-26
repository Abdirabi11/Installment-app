import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';

import type { PrismaClient, Role as RoleType } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Self-service password change and SYSTEM_ADMIN deactivation / reactivation,
// through the real app against live Postgres and Redis.
const envPath = fileURLToPath(new URL('../.env', import.meta.url));
const match = /^DATABASE_URL="?(.*?)"?$/m.exec(readFileSync(envPath, 'utf-8'));
if (!match?.[1]) {
  throw new Error('account.routes.test.ts requires a real DATABASE_URL in packages/api/.env to run against');
}
process.env['DATABASE_URL'] = process.env['TEST_DATABASE_URL'] ?? match[1]; // TEST_DATABASE_URL: run against a separate test database

const TAG = `ACCT-${Date.now()}`;
const PASSWORD = 'Original-Passphrase-77';
const USER_AGENT = 'account-routes-test';

let prisma: PrismaClient;
let Role: typeof RoleType;
let server: Server;
let baseUrl: string;
let closeAll: () => Promise<void>;
let resetRateLimits: () => Promise<void>;

type Actor = { id: string; token: string };
let branch: { id: string };
let admin: Actor;
let agent: Actor; // non-admin, for the access-control check
const userIds: string[] = [];

type Res = { status: number; body: Record<string, unknown> & { error?: { code: string } }; setCookie: string | null };

const call = async (
  method: 'GET' | 'POST',
  path: string,
  opts: { token?: string; body?: unknown; cookie?: string; idempotent?: boolean } = {},
): Promise<Res> => {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'user-agent': USER_AGENT,
      ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
      ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(opts.cookie ? { cookie: opts.cookie } : {}),
      ...(opts.idempotent ? { 'idempotency-key': `${TAG}-${randomUUID()}` } : {}),
    },
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : {}) as Res['body'], setCookie: res.headers.get('set-cookie') };
};

const makeUser = async (role: RoleType, name: string): Promise<{ id: string; email: string }> => {
  const { hashPassword } = await import('../src/security/password.js');
  const email = `${TAG.toLowerCase()}-${name}-${randomUUID().slice(0, 4)}@example.com`;
  const user = await prisma.user.create({
    data: { email, passwordHash: await hashPassword(PASSWORD), fullName: `${TAG} ${name}`, role, branchId: branch.id },
  });
  userIds.push(user.id);
  return { id: user.id, email };
};

const makeTokenActor = async (role: RoleType, name: string, branchId: string | null): Promise<Actor> => {
  const { signAccessToken } = await import('../src/security/jwt.js');
  const user = await prisma.user.create({
    data: { email: `${TAG.toLowerCase()}-${name}@example.com`, passwordHash: 'x', fullName: `${TAG} ${name}`, role, branchId },
  });
  userIds.push(user.id);
  const now = new Date();
  const session = await prisma.session.create({
    data: {
      userId: user.id,
      refreshTokenHash: `${TAG}-${name}-${randomUUID()}`,
      familyId: randomUUID(),
      expiresAt: new Date(now.getTime() + 3_600_000),
      mfaAt: now,
      stepUpAt: now,
    },
  });
  return { id: user.id, token: await signAccessToken({ sub: user.id, role, branchId, sessionId: session.id, mfa: true }) };
};

const login = (email: string, password = PASSWORD) => call('POST', '/auth/login', { body: { email, password } });

const openSocket = async (token: string): Promise<string> => {
  const open = await fetch(`${baseUrl}/socket.io/?EIO=4&transport=polling`);
  const sid = (JSON.parse((await open.text()).slice(1)) as { sid: string }).sid;
  const url = `${baseUrl}/socket.io/?EIO=4&transport=polling&sid=${sid}`;
  await fetch(url, { method: 'POST', body: `40${JSON.stringify({ token })}`, headers: { 'content-type': 'text/plain' } });
  expect((await (await fetch(url)).text()).startsWith('40')).toBe(true);
  return url;
};

const socketWasDisconnected = async (url: string): Promise<boolean> => {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(5_000) });
    const text = await res.text();
    return res.status === 400 || text.includes('41') || text.startsWith('1');
  } catch {
    return false;
  }
};

const auditRow = (action: string, entityId: string, userId: string) =>
  prisma.auditLog.findFirst({ where: { action, entityId, userId }, orderBy: { id: 'desc' } });

beforeAll(async () => {
  ({ prisma } = await import('../src/db.js'));
  ({ Role } = await import('@prisma/client'));
  const { createApp } = await import('../src/app.js');
  const { initSocketServer } = await import('../src/realtime/socket.js');
  const { closeEmitter } = await import('../src/realtime/emitter.js');
  const { redis } = await import('../src/redis.js');

  resetRateLimits = async () => {
    const keys = await redis.keys('rl:*');
    if (keys.length > 0) await redis.del(...keys);
  };

  server = createApp().listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const sockets = initSocketServer(server);
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  closeAll = async () => {
    await sockets.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await closeEmitter();
    await redis.quit();
  };

  branch = await prisma.branch.create({ data: { code: `${TAG}-B`, name: `${TAG} Branch` } });
  admin = await makeTokenActor(Role.SYSTEM_ADMIN, 'admin', null);
  agent = await makeTokenActor(Role.COLLECTION_AGENT, 'agent', branch.id);
}, 60_000);

beforeEach(async () => {
  await resetRateLimits();
});

afterAll(async () => {
  await prisma.idempotencyRecord.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.session.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await prisma.branch.deleteMany({ where: { id: branch.id } });
  await resetRateLimits();
  await closeAll();
  await prisma.$disconnect();
}, 60_000);

describe('changing your own password', () => {
  it('wrong current password: 422 (not a sign-out 401), audited as a failed attempt, nothing changes', async () => {
    const user = await makeUser(Role.COLLECTION_AGENT, 'wrong');
    const token = (await login(user.email)).body['accessToken'] as string;

    const res = await call('POST', '/auth/password', { token, body: { currentPassword: 'not-it', newPassword: 'Another-Passphrase-88' } });
    expect(res.status).toBe(422);
    expect(res.body.error?.code).toBe('CURRENT_PASSWORD_INCORRECT');
    expect(await prisma.auditLog.count({ where: { userId: user.id, action: 'auth.login_failed', note: 'password_change_wrong_current' } })).toBe(1);
    expect((await login(user.email)).status).toBe(200); // old password still works
  });

  it('refuses weak passwords: too short, unchanged, or containing the email name', async () => {
    const user = await makeUser(Role.COLLECTION_AGENT, 'weakling');
    const token = (await login(user.email)).body['accessToken'] as string;
    const change = (newPassword: string) => call('POST', '/auth/password', { token, body: { currentPassword: PASSWORD, newPassword } });

    expect((await change('short')).status).toBe(400);
    expect((await change(PASSWORD)).status).toBe(400);
    const withEmail = await change(`My-${user.email.split('@')[0] ?? ''}-Pass`);
    expect(withEmail.body.error?.code).toBe('PASSWORD_CONTAINS_EMAIL');
  });

  it('success: new password works, old does not; every other session ends; this one continues; audited', async () => {
    const user = await makeUser(Role.COLLECTION_AGENT, 'changer');
    const current = (await login(user.email)).body['accessToken'] as string;
    const otherDevice = (await login(user.email)).body['accessToken'] as string;
    const otherSocket = await openSocket(otherDevice);
    await resetRateLimits();

    const res = await call('POST', '/auth/password', {
      token: current,
      body: { currentPassword: PASSWORD, newPassword: 'Fresh-Passphrase-2026!' },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body['otherSessionsRevoked']).toBe(1);

    expect((await call('GET', '/files', { token: current })).status).toBe(200);
    expect((await call('GET', '/files', { token: otherDevice })).status).toBe(401);
    expect(await socketWasDisconnected(otherSocket)).toBe(true);
    expect((await login(user.email)).status).toBe(401);
    expect((await login(user.email, 'Fresh-Passphrase-2026!')).status).toBe(200);

    const row = await auditRow('auth.password_changed', user.id, user.id);
    expect(row?.newValue).toMatchObject({ mustChangePassword: false, otherSessionsRevoked: 1 });
    expect(row?.userAgent).toBe(USER_AGENT);
    expect(row?.requestId).toBeTruthy();
    expect(JSON.stringify(row, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v))).not.toMatch(/Fresh-Passphrase|Original-Passphrase/);
  });

  it('an account on a temporary password can only change it — every other route, and the socket, refuse it', async () => {
    const user = await makeUser(Role.COLLECTION_AGENT, 'temp');
    await prisma.user.update({ where: { id: user.id }, data: { mustChangePassword: true } });
    const signIn = await login(user.email);
    const token = signIn.body['accessToken'] as string;
    expect((signIn.body['user'] as { mustChangePassword: boolean }).mustChangePassword).toBe(true);

    for (const path of ['/files', '/customers', '/tasks', '/dashboard']) {
      const res = await call('GET', path, { token });
      expect(res.status, path).toBe(403);
      expect(res.body.error?.code, path).toBe('PASSWORD_CHANGE_REQUIRED');
    }
    const open = await fetch(`${baseUrl}/socket.io/?EIO=4&transport=polling`);
    const sid = (JSON.parse((await open.text()).slice(1)) as { sid: string }).sid;
    const url = `${baseUrl}/socket.io/?EIO=4&transport=polling&sid=${sid}`;
    await fetch(url, { method: 'POST', body: `40${JSON.stringify({ token })}`, headers: { 'content-type': 'text/plain' } });
    expect((await (await fetch(url)).text()).startsWith('44')).toBe(true);

    expect((await call('POST', '/auth/password', { token, body: { currentPassword: PASSWORD, newPassword: 'Now-My-Own-Pass-99' } })).status).toBe(200);
    expect((await call('GET', '/files', { token })).status).toBe(200);
    const row = await auditRow('auth.password_changed', user.id, user.id);
    expect(row?.note).toBe('replaced administrator-issued temporary password');
  });
});

describe('deactivating and reactivating users', () => {
  it('only a SYSTEM_ADMIN can: others get 403, audited, with no effect', async () => {
    const target = await makeUser(Role.COLLECTION_AGENT, 'protected');
    for (const path of [`/admin/users/${target.id}/deactivate`, `/admin/users/${target.id}/reactivate`]) {
      const res = await call('POST', path, { token: agent.token, body: { reason: 'not allowed' }, idempotent: true });
      expect(res.status, path).toBe(403);
      expect(res.body.error?.code, path).toBe('ROLE_NOT_ELIGIBLE');
    }
    expect((await prisma.user.findUniqueOrThrow({ where: { id: target.id } })).isActive).toBe(true);
  });

  it('deactivation is instant and total — token, refresh, socket and login all die — and fully audited; reactivation restores login', async () => {
    const target = await makeUser(Role.COLLECTION_AGENT, 'leaver');
    const signIn = await login(target.email);
    const token = signIn.body['accessToken'] as string;
    const cookie = (signIn.setCookie ?? '').split(';')[0] as string;
    const socket = await openSocket(token);
    expect((await call('GET', '/files', { token })).status).toBe(200);

    const res = await call('POST', `/admin/users/${target.id}/deactivate`, {
      token: admin.token,
      body: { reason: 'left the company' },
      idempotent: true,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body['sessionsRevoked']).toBe(1);
    expect((res.body['user'] as { isActive: boolean }).isActive).toBe(false);

    expect((await call('GET', '/files', { token })).status).toBe(401);
    expect((await call('POST', '/auth/refresh', { cookie })).status).toBe(401);
    expect(await socketWasDisconnected(socket)).toBe(true);
    expect((await login(target.email)).status).toBe(401);

    const row = await auditRow('user.deactivate', target.id, admin.id);
    expect(row?.note).toBe('left the company');
    expect(row?.oldValue).toMatchObject({ isActive: true });
    expect(row?.newValue).toMatchObject({ isActive: false, sessionsRevoked: 1 });
    expect(row?.ip).toBeTruthy();
    expect(row?.userAgent).toBe(USER_AGENT);
    expect(row?.requestId).toBeTruthy();

    const again = await call('POST', `/admin/users/${target.id}/deactivate`, { token: admin.token, body: { reason: 'twice' }, idempotent: true });
    expect(again.body.error?.code).toBe('USER_ALREADY_INACTIVE');

    await resetRateLimits();
    const back = await call('POST', `/admin/users/${target.id}/reactivate`, { token: admin.token, body: { reason: 'rehired' }, idempotent: true });
    expect(back.status).toBe(200);
    expect((await login(target.email)).status).toBe(200);
    const reRow = await auditRow('user.reactivate', target.id, admin.id);
    expect(reRow?.note).toBe('rehired');
    expect(reRow?.newValue).toMatchObject({ isActive: true });
  });

  it('an administrator cannot deactivate themselves', async () => {
    const res = await call('POST', `/admin/users/${admin.id}/deactivate`, { token: admin.token, body: { reason: 'oops' }, idempotent: true });
    expect(res.status).toBe(422);
    expect(res.body.error?.code).toBe('CANNOT_TARGET_SELF');
  });
});

describe('login timing (email enumeration)', () => {
  // Every failed login must run exactly one Argon2id verification, whether the
  // email is unknown, the account is inactive, or the password is wrong —
  // otherwise response time reveals which emails are registered.
  it('unknown email, inactive account and wrong password each cost one Argon2id verify and fail identically', async () => {
    const argon2 = (await import('argon2')).default;
    const active = await makeUser(Role.COLLECTION_AGENT, 'timing-active');
    const inactive = await makeUser(Role.COLLECTION_AGENT, 'timing-inactive');
    await prisma.user.update({ where: { id: inactive.id }, data: { isActive: false } });

    const spy = vi.spyOn(argon2, 'verify');
    try {
      for (const [email, password] of [
        [`${TAG.toLowerCase()}-nobody@example.com`, PASSWORD],
        [inactive.email, PASSWORD],
        [active.email, 'Wrong-Passphrase-00'],
      ] as const) {
        spy.mockClear();
        const res = await login(email, password);
        expect(res.status, email).toBe(401);
        expect(res.body.error, email).toMatchObject({ code: 'UNAUTHORIZED', message: 'Invalid credentials' });
        expect(spy, email).toHaveBeenCalledTimes(1);
      }
    } finally {
      spy.mockRestore();
    }
  });
});

describe('socket room joins are rate limited per socket', () => {
  it('acks the first JOIN_LIMIT joins (mixed events) and refuses the rest before any lookup', async () => {
    const { JOIN_LIMIT } = await import('../src/realtime/joinRateLimit.js');
    const url = await openSocket(agent.token);

    // Socket.IO v4 over long-polling: `42<ackId>[event, arg]` emits with an
    // ack, `43<ackId>[result]` is the ack; packets are \x1e-separated.
    const total = JOIN_LIMIT + 5;
    const packets = Array.from({ length: total }, (_, i) =>
      i % 2 === 0 ? `42${i}${JSON.stringify(['join:branch', branch.id])}` : `42${i}${JSON.stringify(['join:file', randomUUID()])}`,
    );
    await fetch(url, { method: 'POST', body: packets.join('\x1e'), headers: { 'content-type': 'text/plain' } });

    const acks = new Map<number, boolean>();
    const deadline = Date.now() + 10_000;
    while (acks.size < total && Date.now() < deadline) {
      const text = await (await fetch(url, { signal: AbortSignal.timeout(5_000) })).text();
      for (const packet of text.split('\x1e')) {
        const m = /^43(\d+)\[(true|false)\]$/.exec(packet);
        if (m) acks.set(Number(m[1]), m[2] === 'true');
      }
    }
    expect(acks.size).toBe(total);
    // Branch joins to the agent's own branch are allowed; random file ids
    // are not theirs — so within the budget, even ids succeed, odd fail.
    for (let i = 0; i < JOIN_LIMIT; i += 1) expect(acks.get(i), `join ${i}`).toBe(i % 2 === 0);
    // Past the budget, even an otherwise-allowed branch join is refused.
    for (let i = JOIN_LIMIT; i < total; i += 1) expect(acks.get(i), `join ${i}`).toBe(false);
  });
});
