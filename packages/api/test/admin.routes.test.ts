import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';

import type { Permission as PermissionType, PrismaClient, Role as RoleType } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// SYSTEM_ADMIN user & permission management — through the real app (auth,
// liveness, MFA, RBAC incl. step-up, validation, idempotency, error
// middleware) against live Postgres and Redis. Two questions throughout:
// can anyone but a SYSTEM_ADMIN do this, and does every action leave a
// complete audit row?
const envPath = fileURLToPath(new URL('../.env', import.meta.url));
const match = /^DATABASE_URL="?(.*?)"?$/m.exec(readFileSync(envPath, 'utf-8'));
if (!match?.[1]) {
  throw new Error('admin.routes.test.ts requires a real DATABASE_URL in packages/api/.env to run against');
}
process.env['DATABASE_URL'] = process.env['TEST_DATABASE_URL'] ?? match[1]; // TEST_DATABASE_URL: run against a separate test database

const TAG = `ADM-${Date.now()}`;
const PASSWORD = 'Correct-Horse-Battery-9';
const USER_AGENT = 'admin-routes-test';

let prisma: PrismaClient;
let Role: typeof RoleType;
let Permission: typeof PermissionType;
let server: Server;
let baseUrl: string;
let closeAll: () => Promise<void>;
let resetAuthRateLimits: () => Promise<void>;
let generateTotpCode: typeof import('../src/security/totp.js').generateTotpCode;

type Actor = { id: string; token: string; sessionId: string };
let branch: { id: string };
let inactiveBranch: { id: string };
let admin: Actor; // fresh step-up
let adminNoStepUp: Actor; // same admin, a session without step-up
let agent: Actor;
let manager: Actor;
let accounting: Actor;
let gm: Actor; // holds every permission it is eligible for
const createdEmails: string[] = [];
const userIds: string[] = [];

type Json = Record<string, unknown> & { error?: { code: string } };
type Res = { status: number; body: Json; setCookie: string | null };

const call = async (
  method: 'GET' | 'POST' | 'PATCH',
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
  return { status: res.status, body: (text ? JSON.parse(text) : {}) as Json, setCookie: res.headers.get('set-cookie') };
};

const makeActor = async (
  role: RoleType,
  name: string,
  opts: { stepUp?: boolean; existingUserId?: string; totpSecret?: string } = {},
): Promise<Actor> => {
  const { signAccessToken } = await import('../src/security/jwt.js');
  const { hashPassword } = await import('../src/security/password.js');
  const { encrypt } = await import('../src/security/encryption.js');
  const branchScoped = role === Role.COLLECTION_AGENT || role === Role.BRANCH_MANAGER;
  const userId =
    opts.existingUserId ??
    (
      await prisma.user.create({
        data: {
          email: `${TAG.toLowerCase()}-${name}@example.com`,
          passwordHash: await hashPassword(PASSWORD),
          fullName: `${TAG} ${name}`,
          role,
          branchId: branchScoped ? branch.id : null,
          ...(opts.totpSecret ? { totpSecret: encrypt(opts.totpSecret), totpEnabled: true } : {}),
        },
      })
    ).id;
  if (!opts.existingUserId) userIds.push(userId);
  const now = new Date();
  const session = await prisma.session.create({
    data: {
      userId,
      refreshTokenHash: `${TAG}-${name}-${randomUUID()}`,
      familyId: randomUUID(),
      expiresAt: new Date(now.getTime() + 60 * 60 * 1000),
      mfaAt: now,
      ...(opts.stepUp === false ? {} : { stepUpAt: now }),
    },
  });
  const token = await signAccessToken({
    sub: userId,
    role,
    branchId: branchScoped ? branch.id : null,
    sessionId: session.id,
    mfa: true,
  });
  return { id: userId, token, sessionId: session.id };
};

const login = (email: string, password = PASSWORD) => call('POST', '/auth/login', { body: { email, password } });

const auditRows = (action: string, entityId?: string) =>
  prisma.auditLog.findMany({ where: { action, userId: admin.id, ...(entityId ? { entityId } : {}) }, orderBy: { id: 'asc' } });

const expectCompleteAuditRow = (row: { ip: string | null; userAgent: string | null; requestId: string | null } | undefined): void => {
  expect(row).toBeDefined();
  expect(row?.ip).toBeTruthy();
  expect(row?.userAgent).toBe(USER_AGENT);
  expect(row?.requestId).toBeTruthy();
};

// Socket.IO over long-polling (no client library needed): see mfa.routes.test.ts.
const openSocket = async (token: string): Promise<string> => {
  const open = await fetch(`${baseUrl}/socket.io/?EIO=4&transport=polling`);
  const sid = (JSON.parse((await open.text()).slice(1)) as { sid: string }).sid;
  const url = `${baseUrl}/socket.io/?EIO=4&transport=polling&sid=${sid}`;
  await fetch(url, { method: 'POST', body: `40${JSON.stringify({ token })}`, headers: { 'content-type': 'text/plain' } });
  const reply = await (await fetch(url)).text();
  expect(reply.startsWith('40'), reply).toBe(true);
  return url;
};

// After a server-side disconnect the next poll returns a close/disconnect
// packet, or the engine.io session is already gone (400). A live socket
// would instead block this poll for the full ping interval — hence the timeout.
const socketWasDisconnected = async (url: string): Promise<boolean> => {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(5_000) });
    const text = await res.text();
    return res.status === 400 || text.includes('41') || text.startsWith('1');
  } catch {
    return false;
  }
};

beforeAll(async () => {
  ({ prisma } = await import('../src/db.js'));
  ({ Role, Permission } = await import('@prisma/client'));
  ({ generateTotpCode } = await import('../src/security/totp.js'));
  const { createApp } = await import('../src/app.js');
  const { initSocketServer } = await import('../src/realtime/socket.js');
  const { closeEmitter } = await import('../src/realtime/emitter.js');
  const { redis } = await import('../src/redis.js');

  // Every request here comes from 127.0.0.1, and the app-wide limiter runs
  // before authentication (so it keys on IP): clear all rate-limit counters
  // before each test so they measure the admin logic, not the limiters.
  resetAuthRateLimits = async () => {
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
  inactiveBranch = await prisma.branch.create({ data: { code: `${TAG}-X`, name: `${TAG} Closed`, isActive: false } });

  admin = await makeActor(Role.SYSTEM_ADMIN, 'admin');
  adminNoStepUp = await makeActor(Role.SYSTEM_ADMIN, 'admin', { stepUp: false, existingUserId: admin.id });
  agent = await makeActor(Role.COLLECTION_AGENT, 'agent');
  manager = await makeActor(Role.BRANCH_MANAGER, 'manager');
  accounting = await makeActor(Role.ACCOUNTING, 'accounting');
  gm = await makeActor(Role.GENERAL_MANAGER, 'gm');
  await prisma.userPermission.createMany({
    data: Object.values(Permission).map((permission) => ({ userId: gm.id, permission, grantedBy: gm.id })),
  });
}, 60_000);

beforeEach(async () => {
  await resetAuthRateLimits();
});

afterAll(async () => {
  const created = await prisma.user.findMany({ where: { email: { in: createdEmails } }, select: { id: true } });
  const ids = [...userIds, ...created.map((u) => u.id)];
  await prisma.recoveryCode.deleteMany({ where: { userId: { in: ids } } });
  await prisma.userPermission.deleteMany({ where: { userId: { in: ids } } });
  await prisma.idempotencyRecord.deleteMany({ where: { userId: { in: ids } } });
  await prisma.session.deleteMany({ where: { userId: { in: ids } } });
  await prisma.user.deleteMany({ where: { id: { in: ids } } });
  await prisma.branch.deleteMany({ where: { id: { in: [branch.id, inactiveBranch.id] } } });
  await resetAuthRateLimits();
  await closeAll();
  await prisma.$disconnect();
}, 60_000);

const email = (name: string): string => {
  const e = `${TAG.toLowerCase()}-${name}-${randomUUID().slice(0, 6)}@example.com`;
  createdEmails.push(e);
  return e;
};

// ── Only SYSTEM_ADMIN ──────────────────────────────────────────────────────

// Shared with GENERAL_MANAGER: remote logout (TERMINATE_SESSIONS) and the
// branch list (MANAGE_BRANCHES).
const SESSION_ROUTES: readonly string[] = ['list sessions', 'terminate all sessions', 'terminate one session', 'list branches'];

describe('only a SYSTEM_ADMIN can reach user management (GENERAL_MANAGER: remote logout only)', () => {
  const routes = (): Array<{ name: string; method: 'GET' | 'POST' | 'PATCH'; path: string; body?: unknown }> => [
    { name: 'list users', method: 'GET', path: '/admin/users' },
    { name: 'list branches', method: 'GET', path: '/admin/branches' },
    { name: 'create user', method: 'POST', path: '/admin/users', body: { email: email('denied'), fullName: 'X', role: 'SYSTEM_ADMIN' } },
    { name: 'get user', method: 'GET', path: `/admin/users/${agent.id}` },
    { name: 'edit user name', method: 'PATCH', path: `/admin/users/${agent.id}`, body: { fullName: 'Denied Name', reason: 'deny test' } },
    { name: 'list sessions', method: 'GET', path: `/admin/users/${agent.id}/sessions` },
    { name: 'terminate all sessions', method: 'POST', path: `/admin/users/${agent.id}/sessions/revoke`, body: { reason: 'deny test' } },
    {
      name: 'terminate one session',
      method: 'POST',
      path: `/admin/users/${agent.id}/sessions/${agent.sessionId}/revoke`,
      body: { reason: 'deny test' },
    },
    {
      name: 'grant permission',
      method: 'POST',
      path: `/admin/users/${manager.id}/permissions`,
      body: { permission: 'COLLECTION_CANCEL', reason: 'deny test' },
    },
    {
      name: 'revoke permission',
      method: 'POST',
      path: `/admin/users/${gm.id}/permissions/DEBT_WRITE_OFF/revoke`,
      body: { reason: 'deny test' },
    },
    { name: 'reset 2FA', method: 'POST', path: `/admin/users/${gm.id}/totp/reset`, body: { reason: 'deny test' } },
    { name: 'change role/branch', method: 'POST', path: `/admin/users/${agent.id}/access`, body: { role: 'GENERAL_MANAGER', reason: 'deny test' } },
    { name: 'reset password', method: 'POST', path: `/admin/users/${agent.id}/password-reset`, body: { reason: 'deny test' } },
    { name: 'deactivate user', method: 'POST', path: `/admin/users/${agent.id}/deactivate`, body: { reason: 'deny test' } },
    { name: 'reactivate user', method: 'POST', path: `/admin/users/${agent.id}/reactivate`, body: { reason: 'deny test' } },
    { name: 'security audit log', method: 'GET', path: '/admin/audit-logs' },
  ];

  it.each(['agent', 'manager', 'accounting', 'gm'] as const)(
    '%s (MFA-verified, fresh step-up; gm holding every permission) gets 403 ROLE_NOT_ELIGIBLE on every route it is not eligible for, audited, with no effect',
    async (who) => {
      const actor = { agent, manager, accounting, gm }[who];
      const deniedBefore = await prisma.auditLog.count({ where: { action: 'authz.permission_denied', userId: actor.id } });
      const denied = routes().filter((r) => who !== 'gm' || !SESSION_ROUTES.includes(r.name));

      for (const route of denied) {
        const res = await call(route.method, route.path, {
          token: actor.token,
          ...(route.body !== undefined ? { body: route.body, idempotent: true } : {}),
        });
        expect(res.status, `${who} → ${route.name}: ${JSON.stringify(res.body)}`).toBe(403);
        expect(res.body.error?.code, route.name).toBe('ROLE_NOT_ELIGIBLE');
      }

      const deniedAfter = await prisma.auditLog.count({ where: { action: 'authz.permission_denied', userId: actor.id } });
      expect(deniedAfter - deniedBefore).toBe(denied.length);

      // Nothing happened: no grant, no reset, no revoked session, no new user.
      expect(await prisma.userPermission.count({ where: { userId: manager.id } })).toBe(0);
      expect(await prisma.userPermission.count({ where: { userId: gm.id } })).toBe(Object.values(Permission).length);
      expect((await prisma.session.findUniqueOrThrow({ where: { id: agent.sessionId } })).revokedAt).toBeNull();
      expect((await prisma.user.findUniqueOrThrow({ where: { id: agent.id } })).isActive).toBe(true);
      expect((await prisma.user.findUniqueOrThrow({ where: { id: agent.id } })).fullName).not.toBe('Denied Name');
      expect((await prisma.user.findUniqueOrThrow({ where: { id: agent.id } })).role).toBe(Role.COLLECTION_AGENT);
      expect((await prisma.user.findUniqueOrThrow({ where: { id: agent.id } })).mustChangePassword).toBe(false);
      expect(await prisma.user.count({ where: { email: { startsWith: `${TAG.toLowerCase()}-denied` } } })).toBe(0);
    },
  );

  it('an unauthenticated caller gets 401 everywhere', async () => {
    for (const route of routes()) {
      const res = await call(route.method, route.path, route.body !== undefined ? { body: route.body, idempotent: true } : {});
      expect(res.status, route.name).toBe(401);
    }
  });

  it('a SYSTEM_ADMIN without a fresh step-up is refused the security-sensitive routes only', async () => {
    for (const route of routes().filter((r) => ['grant permission', 'revoke permission', 'reset 2FA', 'change role/branch', 'reset password'].includes(r.name))) {
      const res = await call(route.method, route.path, { token: adminNoStepUp.token, body: route.body, idempotent: true });
      expect(res.status, route.name).toBe(403);
      expect(res.body.error?.code, route.name).toBe('STEP_UP_REQUIRED');
    }
    expect((await call('GET', '/admin/users', { token: adminNoStepUp.token })).status).toBe(200);
  });
});

// ── Create user ────────────────────────────────────────────────────────────

describe('user detail', () => {
  it('returns the admin DTO — permissions included, no password hash or TOTP secret — and 404 for an unknown id', async () => {
    const res = await call('GET', `/admin/users/${gm.id}`, { token: admin.token });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: gm.id, role: 'GENERAL_MANAGER', isActive: true });
    expect(Array.isArray(res.body['permissions'])).toBe(true);
    expect((res.body['permissions'] as unknown[]).length).toBeGreaterThan(0);
    for (const secret of ['passwordHash', 'totpSecret', 'refreshTokenHash']) {
      expect(Object.keys(res.body)).not.toContain(secret);
    }
    // A plain read: no step-up needed.
    expect((await call('GET', `/admin/users/${gm.id}`, { token: adminNoStepUp.token })).status).toBe(200);
    expect((await call('GET', `/admin/users/${randomUUID()}`, { token: admin.token })).status).toBe(404);
    expect((await call('GET', '/admin/users/not-a-uuid', { token: admin.token })).status).toBe(400);
  });
});

describe('creating users', () => {
  it('creates an agent in a branch; the one-time password works; the audit row is complete and holds no secret', async () => {
    const newEmail = email('new-agent');
    const res = await call('POST', '/admin/users', {
      token: adminNoStepUp.token, // onboarding doesn't need step-up
      body: { email: newEmail, fullName: 'New Agent', role: 'COLLECTION_AGENT', branchId: branch.id },
      idempotent: true,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const user = res.body['user'] as { id: string; role: string; branchId: string; totpEnabled: boolean };
    const temporaryPassword = res.body['temporaryPassword'] as string;
    expect(user.role).toBe('COLLECTION_AGENT');
    expect(user.branchId).toBe(branch.id);
    expect(temporaryPassword.length).toBeGreaterThanOrEqual(32);
    expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|argon2/);

    const signIn = await login(newEmail, temporaryPassword);
    expect(signIn.status).toBe(200);
    expect((signIn.body['user'] as { mustChangePassword: boolean }).mustChangePassword).toBe(true);
    const tempToken = signIn.body['accessToken'] as string;
    // The temporary password opens exactly one door: replacing itself.
    const blocked = await call('GET', '/files', { token: tempToken });
    expect(blocked.status).toBe(403);
    expect(blocked.body.error?.code).toBe('PASSWORD_CHANGE_REQUIRED');
    const changed = await call('POST', '/auth/password', {
      token: tempToken,
      body: { currentPassword: temporaryPassword, newPassword: 'A-brand-new-passphrase-42' },
    });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect((await call('GET', '/files', { token: tempToken })).status).toBe(200);

    const [row] = await auditRows('user.create', user.id);
    expectCompleteAuditRow(row);
    expect(row?.entityType).toBe('User');
    expect(row?.newValue).toMatchObject({ email: newEmail, role: 'COLLECTION_AGENT', branchId: branch.id });
    const rowJson = JSON.stringify(row, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v));
    expect(rowJson).not.toContain(temporaryPassword);
    expect(rowJson).not.toMatch(/argon2/);
  });

  it('a newly created privileged user is sent to 2FA enrollment at first login, never straight in', async () => {
    const newEmail = email('new-accounting');
    const res = await call('POST', '/admin/users', {
      token: admin.token,
      body: { email: newEmail, fullName: 'New Accountant', role: 'ACCOUNTING' },
      idempotent: true,
    });
    expect(res.status).toBe(201);
    const signIn = await login(newEmail, res.body['temporaryPassword'] as string);
    expect(signIn.body['enrollmentRequired']).toBe(true);
    expect(signIn.body['accessToken']).toBeUndefined();
  });

  it('rejects invalid role/branch combinations, unknown or closed branches, duplicate emails, and missing idempotency keys', async () => {
    const post = (body: unknown, idempotent = true) => call('POST', '/admin/users', { token: admin.token, body, idempotent });

    expect((await post({ email: email('x'), fullName: 'X', role: 'COLLECTION_AGENT' })).status).toBe(400);
    expect((await post({ email: email('x'), fullName: 'X', role: 'ACCOUNTING', branchId: branch.id })).status).toBe(400);

    const unknown = await post({ email: email('x'), fullName: 'X', role: 'BRANCH_MANAGER', branchId: randomUUID() });
    expect(unknown.body.error?.code).toBe('BRANCH_NOT_FOUND');
    const closed = await post({ email: email('x'), fullName: 'X', role: 'BRANCH_MANAGER', branchId: inactiveBranch.id });
    expect(closed.body.error?.code).toBe('BRANCH_NOT_FOUND');

    const agentEmail = (await prisma.user.findUniqueOrThrow({ where: { id: agent.id } })).email;
    const dup = await post({ email: agentEmail.toUpperCase(), fullName: 'X', role: 'SYSTEM_ADMIN' });
    expect(dup.status).toBe(422);
    expect(dup.body.error?.code).toBe('EMAIL_TAKEN');

    const noKey = await post({ email: email('x'), fullName: 'X', role: 'SYSTEM_ADMIN' }, false);
    expect(noKey.body.error?.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });
});

// ── Permissions ────────────────────────────────────────────────────────────

describe('granting and revoking permissions', () => {
  // A real PERM+2FA route, used to prove the grant takes effect: before the
  // grant RBAC stops the manager (PERMISSION_MISSING); after it, the request
  // gets past RBAC to the service (404 — no such collection).
  const managerCancels = () =>
    call('POST', `/collections/${randomUUID()}/cancel`, { token: manager.token, body: { reason: 'probe' }, idempotent: true });

  it('grant opens the operation on the very next request, revoke closes it; both fully audited', async () => {
    const before = await managerCancels();
    expect(before.body.error?.code).toBe('PERMISSION_MISSING');

    const grant = await call('POST', `/admin/users/${manager.id}/permissions`, {
      token: admin.token,
      body: { permission: 'COLLECTION_CANCEL', reason: 'covering branch audit week' },
      idempotent: true,
    });
    expect(grant.status, JSON.stringify(grant.body)).toBe(200);
    expect((await managerCancels()).status).toBe(404);

    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    const regrant = await call('POST', `/admin/users/${manager.id}/permissions`, {
      token: admin.token,
      body: { permission: 'COLLECTION_CANCEL', expiresAt, reason: 'limit to one week' },
      idempotent: true,
    });
    expect(regrant.status).toBe(200);

    const revoke = await call('POST', `/admin/users/${manager.id}/permissions/COLLECTION_CANCEL/revoke`, {
      token: admin.token,
      body: { reason: 'audit week over' },
      idempotent: true,
    });
    expect(revoke.status).toBe(200);
    expect((await managerCancels()).body.error?.code).toBe('PERMISSION_MISSING');

    const entityId = `${manager.id}:COLLECTION_CANCEL`;
    const grants = await auditRows('permission.grant', entityId);
    expect(grants).toHaveLength(2);
    for (const row of grants) expectCompleteAuditRow(row);
    expect(grants[0]?.note).toBe('covering branch audit week');
    expect(grants[0]?.oldValue).toBeNull();
    expect(grants[0]?.newValue).toMatchObject({ targetUserId: manager.id, permission: 'COLLECTION_CANCEL', grantedBy: admin.id });
    expect(grants[1]?.oldValue).toMatchObject({ permission: 'COLLECTION_CANCEL', expiresAt: null });
    expect(grants[1]?.newValue).toMatchObject({ expiresAt });

    const [revoked] = await auditRows('permission.revoke', entityId);
    expectCompleteAuditRow(revoked);
    expect(revoked?.note).toBe('audit week over');
    expect(revoked?.oldValue).toMatchObject({ permission: 'COLLECTION_CANCEL', grantedBy: admin.id, expiresAt });
  });

  it('refuses grants that could never be used, grants to oneself, past expiries, and revoking what was never granted', async () => {
    const grant = (userId: string, body: unknown) =>
      call('POST', `/admin/users/${userId}/permissions`, { token: admin.token, body, idempotent: true });

    const toAgent = await grant(agent.id, { permission: 'DEBT_WRITE_OFF', reason: 'should fail' });
    expect(toAgent.body.error?.code).toBe('PERMISSION_NOT_APPLICABLE');

    const toSelf = await grant(admin.id, { permission: 'DEBT_WRITE_OFF', reason: 'should fail' });
    expect(toSelf.body.error?.code).toBe('CANNOT_TARGET_SELF');

    const past = await grant(manager.id, { permission: 'FILE_CLOSE', expiresAt: '2020-01-01T00:00:00Z', reason: 'should fail' });
    expect(past.body.error?.code).toBe('EXPIRY_IN_PAST');

    const notGranted = await call('POST', `/admin/users/${manager.id}/permissions/FILE_CLOSE/revoke`, {
      token: admin.token,
      body: { reason: 'nothing to revoke' },
      idempotent: true,
    });
    expect(notGranted.status).toBe(404);

    expect(await prisma.userPermission.count({ where: { userId: { in: [agent.id, admin.id, manager.id] } } })).toBe(0);
  });
});

// ── Sessions ───────────────────────────────────────────────────────────────

describe('editing a user’s name', () => {
  it('updates the name, returns the user and audits old name, new name and reason', async () => {
    const target = await makeActor(Role.COLLECTION_AGENT, `rename-${randomUUID().slice(0, 4)}`);
    const before = (await prisma.user.findUniqueOrThrow({ where: { id: target.id } })).fullName;

    const res = await call('PATCH', `/admin/users/${target.id}`, {
      token: admin.token,
      body: { fullName: '  Ayşe Nur Yılmaz  ', reason: 'nüfus kaydına göre düzeltildi' },
      idempotent: true,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ id: target.id, fullName: 'Ayşe Nur Yılmaz' }); // trimmed
    expect((await prisma.user.findUniqueOrThrow({ where: { id: target.id } })).fullName).toBe('Ayşe Nur Yılmaz');

    const [row, ...more] = await auditRows('user.update', target.id);
    expect(more).toHaveLength(0);
    expectCompleteAuditRow(row);
    expect(row?.oldValue).toEqual({ fullName: before });
    expect(row?.newValue).toEqual({ fullName: 'Ayşe Nur Yılmaz' });
    expect(row?.note).toBe('nüfus kaydına göre düzeltildi');

    // The same name again changes nothing and writes no second audit row.
    const again = await call('PATCH', `/admin/users/${target.id}`, {
      token: admin.token,
      body: { fullName: 'Ayşe Nur Yılmaz', reason: 'tekrar gönderildi' },
      idempotent: true,
    });
    expect(again.status).toBe(200);
    expect(await auditRows('user.update', target.id)).toHaveLength(1);
  });

  it('rejects an empty or overlong name, a missing reason, extra fields and an unknown user', async () => {
    const target = await makeActor(Role.COLLECTION_AGENT, `rename-bad-${randomUUID().slice(0, 4)}`);
    for (const body of [
      { fullName: '   ', reason: 'boş isim' },
      { fullName: 'x'.repeat(201), reason: 'çok uzun' },
      { fullName: 'Geçerli İsim' },
      { fullName: 'Geçerli İsim', reason: 'ek alan', role: 'SYSTEM_ADMIN' },
    ]) {
      const res = await call('PATCH', `/admin/users/${target.id}`, { token: admin.token, body, idempotent: true });
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    const missing = await call('PATCH', `/admin/users/${randomUUID()}`, { token: admin.token, body: { fullName: 'Kimse', reason: 'yok' }, idempotent: true });
    expect(missing.status).toBe(404);
    const row = await prisma.user.findUniqueOrThrow({ where: { id: target.id } });
    expect(row.role).toBe(Role.COLLECTION_AGENT);
    expect(await auditRows('user.update', target.id)).toHaveLength(0);
  });
});

describe('editing a user’s email', () => {
  it('updates the sign-in email, audits old and new; login then works with the new address only', async () => {
    const target = await makeActor(Role.COLLECTION_AGENT, `remail-${randomUUID().slice(0, 4)}`);
    const before = (await prisma.user.findUniqueOrThrow({ where: { id: target.id } })).email;
    const next = email('renamed');
    const res = await call('PATCH', `/admin/users/${target.id}`, { token: admin.token, body: { email: next, reason: 'kurumsal adrese geçti' }, idempotent: true });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body['email']).toBe(next);
    const [row] = await auditRows('user.update', target.id);
    expectCompleteAuditRow(row);
    expect(row?.oldValue).toEqual({ email: before });
    expect(row?.newValue).toEqual({ email: next });
    // Sessions stay: an email is not a credential.
    expect((await prisma.session.findUniqueOrThrow({ where: { id: target.sessionId } })).revokedAt).toBeNull();
    expect((await login(next)).status).not.toBe(401);
    expect((await login(before)).status).toBe(401);
  });

  it('refuses an address another user already has, in any letter case', async () => {
    const target = await makeActor(Role.COLLECTION_AGENT, `remail-clash-${randomUUID().slice(0, 4)}`);
    const taken = (await prisma.user.findUniqueOrThrow({ where: { id: agent.id } })).email.toUpperCase();
    const res = await call('PATCH', `/admin/users/${target.id}`, { token: admin.token, body: { email: taken, reason: 'çakışma' }, idempotent: true });
    expect(res.status).toBe(422);
    expect(res.body.error?.code).toBe('EMAIL_TAKEN');
    expect(await auditRows('user.update', target.id)).toHaveLength(0);
  });

  it('needs something to change, and a valid address', async () => {
    for (const body of [{ reason: 'boş' }, { email: 'not-an-email', reason: 'geçersiz' }]) {
      const res = await call('PATCH', `/admin/users/${agent.id}`, { token: admin.token, body, idempotent: true });
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
  });
});

describe('changing a user’s role and branch', () => {
  const change = (actor: Actor, userId: string, body: Record<string, unknown>) =>
    call('POST', `/admin/users/${userId}/access`, { token: actor.token, body: { reason: 'görev değişikliği', ...body }, idempotent: true });

  it('promotes a branch manager to accounting: branch cleared, ineligible permissions revoked, sessions ended — all audited', async () => {
    const target = await makeActor(Role.BRANCH_MANAGER, `promote-${randomUUID().slice(0, 4)}`);
    // DUE_DATE_CHANGE is a branch-manager/GM permission, COLLECTION_CANCEL one accounting may hold too.
    await prisma.userPermission.createMany({
      data: [Permission.DUE_DATE_CHANGE, Permission.COLLECTION_CANCEL].map((permission) => ({ userId: target.id, permission, grantedBy: admin.id })),
    });

    const res = await change(admin, target.id, { role: 'ACCOUNTING', branchId: null });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body['permissionsRevoked']).toEqual([Permission.DUE_DATE_CHANGE]);
    expect(res.body['sessionsRevoked']).toBe(1);
    expect(res.body['user']).toMatchObject({ role: 'ACCOUNTING', branchId: null });

    const row = await prisma.user.findUniqueOrThrow({ where: { id: target.id }, include: { permissions: true } });
    expect(row.role).toBe(Role.ACCOUNTING);
    expect(row.permissions.map((p) => p.permission)).toEqual([Permission.COLLECTION_CANCEL]);
    expect((await prisma.session.findUniqueOrThrow({ where: { id: target.sessionId } })).revokedAt).not.toBeNull();
    // The old token, still carrying BRANCH_MANAGER, is dead.
    expect((await call('GET', '/customers', { token: target.token })).status).toBe(401);

    const [audit] = await auditRows('user.role_change', target.id);
    expectCompleteAuditRow(audit);
    expect(audit?.oldValue).toEqual({ role: 'BRANCH_MANAGER', branchId: branch.id });
    expect(audit?.newValue).toMatchObject({ role: 'ACCOUNTING', branchId: null, permissionsRevoked: ['DUE_DATE_CHANGE'], sessionsRevoked: 1 });
    expect(audit?.note).toBe('görev değişikliği');
    expect(await auditRows('permission.revoke', `${target.id}:DUE_DATE_CHANGE`)).toHaveLength(1);
  });

  it('the same role and branch again changes nothing: no audit row, sessions kept', async () => {
    const target = await makeActor(Role.COLLECTION_AGENT, `same-${randomUUID().slice(0, 4)}`);
    const res = await change(admin, target.id, { role: 'COLLECTION_AGENT', branchId: branch.id });
    expect(res.status).toBe(200);
    expect(res.body['sessionsRevoked']).toBe(0);
    expect(await auditRows('user.role_change', target.id)).toHaveLength(0);
    expect((await prisma.session.findUniqueOrThrow({ where: { id: target.sessionId } })).revokedAt).toBeNull();
  });

  it('refuses while the person still holds open work they would strand; agent → manager in the same branch is fine', async () => {
    const target = await makeActor(Role.COLLECTION_AGENT, `busy-${randomUUID().slice(0, 4)}`);
    const otherBranch = await prisma.branch.create({ data: { code: `${TAG}-O${randomUUID().slice(0, 3)}`, name: `${TAG} Other` } });
    const customer = await prisma.customer.create({
      data: { customerNo: `${TAG}-C-${randomUUID().slice(0, 6)}`, type: 'INDIVIDUAL', fullName: `${TAG} Hasta`, phone: `5${String(Date.now()).slice(-9)}`, branchId: branch.id, assignedUserId: target.id },
    });

    for (const body of [{ role: 'COLLECTION_AGENT', branchId: otherBranch.id }, { role: 'ACCOUNTING', branchId: null }]) {
      const res = await change(admin, target.id, body);
      expect(res.status, JSON.stringify(body)).toBe(422);
      expect(res.body.error?.code).toBe('USER_HAS_OPEN_ASSIGNMENTS');
    }
    expect((await prisma.user.findUniqueOrThrow({ where: { id: target.id } })).role).toBe(Role.COLLECTION_AGENT);

    const promoted = await change(admin, target.id, { role: 'BRANCH_MANAGER', branchId: branch.id });
    expect(promoted.status, JSON.stringify(promoted.body)).toBe(200);
    expect(promoted.body['user']).toMatchObject({ role: 'BRANCH_MANAGER', branchId: branch.id });

    await prisma.customer.delete({ where: { id: customer.id } });
    await prisma.branch.delete({ where: { id: otherBranch.id } });
  });

  it('never on one’s own account, never into an inactive branch, and the branch must match the role', async () => {
    const self = await change(admin, admin.id, { role: 'GENERAL_MANAGER', branchId: null });
    expect(self.status).toBe(422);
    expect(self.body.error?.code).toBe('CANNOT_TARGET_SELF');

    const target = await makeActor(Role.COLLECTION_AGENT, `branchless-${randomUUID().slice(0, 4)}`);
    const closed = await change(admin, target.id, { role: 'COLLECTION_AGENT', branchId: inactiveBranch.id });
    expect(closed.status).toBe(422);
    expect(closed.body.error?.code).toBe('BRANCH_NOT_FOUND');

    for (const body of [
      { role: 'BRANCH_MANAGER' }, // branch-scoped, no branch
      { role: 'GENERAL_MANAGER', branchId: branch.id }, // not branch-scoped, but a branch
      { role: 'OWNER', branchId: null },
      { role: 'ACCOUNTING', branchId: null, isActive: false }, // extra field
    ]) {
      const res = await change(admin, target.id, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    expect(await auditRows('user.role_change', target.id)).toHaveLength(0);
  });
});

describe('resetting a user’s password', () => {
  const reset = (actor: Actor, userId: string, key?: string) =>
    fetch(`${baseUrl}/admin/users/${userId}/password-reset`, {
      method: 'POST',
      headers: {
        'user-agent': USER_AGENT,
        authorization: `Bearer ${actor.token}`,
        'content-type': 'application/json',
        'idempotency-key': key ?? `${TAG}-${randomUUID()}`,
      },
      body: JSON.stringify({ reason: 'personel şifresini unuttu, kimliği yüz yüze doğrulandı' }),
    }).then(async (r) => ({ status: r.status, body: (await r.json()) as Json }));

  it('issues a temporary password once, ends every session, unlocks the account, and audits without the secret', async () => {
    const target = await makeActor(Role.COLLECTION_AGENT, `pwreset-${randomUUID().slice(0, 4)}`);
    const { email: targetEmail } = await prisma.user.findUniqueOrThrow({ where: { id: target.id } });
    const sockUrl = await openSocket(target.token);

    // Locked out: five wrong passwords trip the per-account login limiter
    // (its 429 body is plain text, hence the raw status check).
    const loginStatus = async (password: string): Promise<number> =>
      (
        await fetch(`${baseUrl}/auth/login`, {
          method: 'POST',
          headers: { 'user-agent': USER_AGENT, 'content-type': 'application/json' },
          body: JSON.stringify({ email: targetEmail, password }),
        })
      ).status;
    for (let i = 0; i < 5; i += 1) await loginStatus('wrong-password-123');
    expect(await loginStatus(PASSWORD)).toBe(429);

    const key = `${TAG}-pwreset-${randomUUID()}`;
    const res = await reset(admin, target.id, key);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const temporaryPassword = res.body['temporaryPassword'] as string;
    expect(temporaryPassword.length).toBeGreaterThanOrEqual(32);
    expect(res.body['sessionsRevoked']).toBe(1);
    expect(res.body['user']).toMatchObject({ id: target.id, mustChangePassword: true });
    expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|argon2/);

    // Every session gone: the old token and socket are dead.
    expect((await prisma.session.findUniqueOrThrow({ where: { id: target.sessionId } })).revokedAt).not.toBeNull();
    expect((await call('GET', '/customers', { token: target.token })).status).toBe(401);
    expect(await socketWasDisconnected(sockUrl)).toBe(true);

    // Unlocked, and only the new password works — and it must be replaced first.
    expect((await login(targetEmail, PASSWORD)).status).toBe(401);
    const signIn = await login(targetEmail, temporaryPassword);
    expect(signIn.status, JSON.stringify(signIn.body)).toBe(200);
    expect((signIn.body['user'] as { mustChangePassword: boolean }).mustChangePassword).toBe(true);

    const [row, ...more] = await auditRows('user.password_reset', target.id);
    expect(more).toHaveLength(0);
    expectCompleteAuditRow(row);
    expect(row?.newValue).toEqual({ mustChangePassword: true, sessionsRevoked: 1 });
    expect(row?.note).toBe('personel şifresini unuttu, kimliği yüz yüze doğrulandı');
    const rowJson = JSON.stringify({ oldValue: row?.oldValue, newValue: row?.newValue, note: row?.note });
    expect(rowJson).not.toContain(temporaryPassword);
    expect(rowJson).not.toMatch(/argon2/);

    // A retried request (same key) replays the same password, never a
    // second reset; the replay cache holds it encrypted, not in clear.
    const replay = await reset(admin, target.id, key);
    expect(replay.status).toBe(200);
    expect(replay.body['temporaryPassword']).toBe(temporaryPassword);
    expect(await auditRows('user.password_reset', target.id)).toHaveLength(1);
    const cached = await prisma.idempotencyRecord.findMany({ where: { userId: admin.id, key: { contains: key } } });
    expect(cached.length).toBeGreaterThan(0);
    for (const c of cached) expect(JSON.stringify(c.responseBody ?? null)).not.toContain(temporaryPassword);
  });

  it('never on one’s own account, and an unknown user is 404', async () => {
    const self = await reset(admin, admin.id);
    expect(self.status).toBe(422);
    expect(self.body.error?.code).toBe('CANNOT_TARGET_SELF');
    expect((await reset(admin, randomUUID())).status).toBe(404);
    expect(await prisma.auditLog.count({ where: { action: 'user.password_reset', entityId: admin.id } })).toBe(0);
  });
});

describe('remote logout by the GENERAL_MANAGER', () => {
  it('ends every session of a staff member at once: their next request is 401, audited under the GM', async () => {
    const target = await makeActor(Role.COLLECTION_AGENT, `gm-sess-${randomUUID().slice(0, 4)}`);
    const targetEmail = (await prisma.user.findUniqueOrThrow({ where: { id: target.id } })).email;
    const second = await login(targetEmail);
    const other = second.body['accessToken'] as string;
    const cookie = (second.setCookie ?? '').split(';')[0] as string;

    const listed = await call('GET', `/admin/users/${target.id}/sessions`, { token: gm.token });
    expect(listed.status, JSON.stringify(listed.body)).toBe(200);
    expect((listed.body['items'] as unknown[]).length).toBe(2);

    const res = await call('POST', `/admin/users/${target.id}/sessions/revoke`, {
      token: gm.token,
      body: { reason: 'telefon kayboldu' },
      idempotent: true,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body['revoked']).toBe(2);
    expect((await call('GET', '/files', { token: target.token })).status).toBe(401);
    expect((await call('GET', '/files', { token: other })).status).toBe(401);
    expect((await call('POST', '/auth/refresh', { cookie })).status).toBe(401);

    const row = await prisma.auditLog.findFirst({ where: { action: 'auth.session_revoked', entityId: target.id, userId: gm.id } });
    expectCompleteAuditRow(row ?? undefined);
    expect(row?.note).toBe('admin_terminated: telefon kayboldu');
  });

  it('cannot see or end a SYSTEM_ADMIN’s sessions', async () => {
    const target = await makeActor(Role.SYSTEM_ADMIN, `gm-vs-admin-${randomUUID().slice(0, 4)}`);
    const listed = await call('GET', `/admin/users/${target.id}/sessions`, { token: gm.token });
    expect(listed.status).toBe(403);
    expect(listed.body.error?.code).toBe('TARGET_NOT_ALLOWED');
    const res = await call('POST', `/admin/users/${target.id}/sessions/revoke`, { token: gm.token, body: { reason: 'should not work' }, idempotent: true });
    expect(res.status).toBe(403);
    expect(res.body.error?.code).toBe('TARGET_NOT_ALLOWED');
    expect((await prisma.session.findUniqueOrThrow({ where: { id: target.sessionId } })).revokedAt).toBeNull();
    expect((await call('GET', `/admin/users/${target.id}/sessions`, { token: admin.token })).status).toBe(200);
  });
});

describe('terminating sessions', () => {
  it('one session: its token, refresh cookie and socket die immediately; the user’s other session is untouched', async () => {
    const target = await makeActor(Role.COLLECTION_AGENT, `sess-target-${randomUUID().slice(0, 4)}`);
    const targetEmail = (await prisma.user.findUniqueOrThrow({ where: { id: target.id } })).email;
    const first = await login(targetEmail);
    const second = await login(targetEmail);
    const t1 = first.body['accessToken'] as string;
    const t2 = second.body['accessToken'] as string;
    const cookie1 = (first.setCookie ?? '').split(';')[0] as string;
    const socketUrl = await openSocket(t1);

    const listed = await call('GET', `/admin/users/${target.id}/sessions`, { token: admin.token });
    const sessions = listed.body['items'] as Array<{ id: string; familyId: string }>;
    expect(sessions.length).toBe(3); // makeActor's + two logins
    const { verifyAccessToken } = await import('../src/security/jwt.js');
    const s1 = (await verifyAccessToken(t1)).sessionId;

    const res = await call('POST', `/admin/users/${target.id}/sessions/${s1}/revoke`, {
      token: admin.token,
      body: { reason: 'lost laptop' },
      idempotent: true,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body['revoked']).toBe(1);

    expect((await call('GET', '/files', { token: t1 })).status).toBe(401);
    expect((await call('POST', '/auth/refresh', { cookie: cookie1 })).status).toBe(401);
    expect(await socketWasDisconnected(socketUrl)).toBe(true);
    expect((await call('GET', '/files', { token: t2 })).status).toBe(200);

    const [row] = await auditRows('auth.session_revoked', s1);
    expectCompleteAuditRow(row);
    expect(row?.entityType).toBe('Session');
    expect(row?.note).toBe('admin_terminated: lost laptop');
    expect(row?.newValue).toMatchObject({ targetUserId: target.id, scope: 'session', sessionsRevoked: 1 });

    // Shows up on the §14.1 security screen as a SESSION_REVOKED event.
    const screen = await call('GET', `/admin/audit-logs?eventType=SESSION_REVOKED&userId=${admin.id}`, { token: admin.token });
    expect((screen.body['items'] as Array<{ entityId: string }>).some((e) => e.entityId === s1)).toBe(true);
  });

  it('all sessions: every token of the user dies at once, and it is audited', async () => {
    const target = await makeActor(Role.COLLECTION_AGENT, `sess-all-${randomUUID().slice(0, 4)}`);
    const targetEmail = (await prisma.user.findUniqueOrThrow({ where: { id: target.id } })).email;
    const other = (await login(targetEmail)).body['accessToken'] as string;
    expect((await call('GET', '/files', { token: target.token })).status).toBe(200);

    const res = await call('POST', `/admin/users/${target.id}/sessions/revoke`, {
      token: admin.token,
      body: { reason: 'offboarded' },
      idempotent: true,
    });
    expect(res.body['revoked']).toBe(2);
    expect((await call('GET', '/files', { token: target.token })).status).toBe(401);
    expect((await call('GET', '/files', { token: other })).status).toBe(401);

    const [row] = await auditRows('auth.session_revoked', target.id);
    expectCompleteAuditRow(row);
    expect(row?.newValue).toMatchObject({ scope: 'all', sessionsRevoked: 2 });
  });

  it('liveness follows the rotation family: a refresh keeps the pre-refresh token alive; logout kills both', async () => {
    const target = await makeActor(Role.COLLECTION_AGENT, `sess-rot-${randomUUID().slice(0, 4)}`);
    const targetEmail = (await prisma.user.findUniqueOrThrow({ where: { id: target.id } })).email;
    const signIn = await login(targetEmail);
    const before = signIn.body['accessToken'] as string;
    const cookie = (signIn.setCookie ?? '').split(';')[0] as string;

    const refreshed = await call('POST', '/auth/refresh', { cookie });
    expect(refreshed.status).toBe(200);
    const after = refreshed.body['accessToken'] as string;
    expect((await call('GET', '/files', { token: before })).status).toBe(200);
    expect((await call('GET', '/files', { token: after })).status).toBe(200);

    const newCookie = (refreshed.setCookie ?? '').split(';')[0] as string;
    expect((await call('POST', '/auth/logout', { cookie: newCookie })).status).toBe(204);
    expect((await call('GET', '/files', { token: before })).status).toBe(401);
    expect((await call('GET', '/files', { token: after })).status).toBe(401);
  });
});

// ── 2FA reset ──────────────────────────────────────────────────────────────

describe('resetting 2FA', () => {
  it('clears the secret and recovery codes, ends every session, forces re-enrollment — fully audited, no secret in the log', async () => {
    const targetEmail = email('gm-lost-phone');
    const created = await call('POST', '/admin/users', {
      token: admin.token,
      body: { email: targetEmail, fullName: 'GM Lost Phone', role: 'GENERAL_MANAGER' },
      idempotent: true,
    });
    const targetId = (created.body['user'] as { id: string }).id;
    const tempPassword = created.body['temporaryPassword'] as string;

    // Enroll exactly as a real user would.
    const { enrollmentToken } = (await login(targetEmail, tempPassword)).body as { enrollmentToken: string };
    const { secret } = (await call('POST', '/auth/login/enroll/start', { body: { enrollmentToken } })).body as { secret: string };
    const enrolled = await call('POST', '/auth/login/enroll/verify', { body: { enrollmentToken, code: generateTotpCode(secret) } });
    const gmToken = enrolled.body['accessToken'] as string;
    const newPassword = 'Gm-own-passphrase-2026';
    expect(
      (await call('POST', '/auth/password', { token: gmToken, body: { currentPassword: tempPassword, newPassword } })).status,
    ).toBe(200);
    expect((await call('GET', '/dashboard', { token: gmToken })).status).toBe(200);
    expect(await prisma.recoveryCode.count({ where: { userId: targetId, usedAt: null } })).toBe(10);
    await resetAuthRateLimits();

    const reset = await call('POST', `/admin/users/${targetId}/totp/reset`, {
      token: admin.token,
      body: { reason: 'phone lost, identity confirmed in person' },
      idempotent: true,
    });
    expect(reset.status, JSON.stringify(reset.body)).toBe(200);
    expect(reset.body).toMatchObject({ recoveryCodesCleared: 10, sessionsRevoked: 1 });

    expect((await call('GET', '/dashboard', { token: gmToken })).status).toBe(401);
    const user = await prisma.user.findUniqueOrThrow({ where: { id: targetId } });
    expect(user.totpEnabled).toBe(false);
    expect(user.totpSecret).toBeNull();
    expect(await prisma.recoveryCode.count({ where: { userId: targetId, usedAt: null } })).toBe(0);

    const again = await login(targetEmail, newPassword);
    expect(again.body['enrollmentRequired']).toBe(true);
    expect(again.body['accessToken']).toBeUndefined();

    const [row] = await auditRows('user.totp_reset', targetId);
    expectCompleteAuditRow(row);
    expect(row?.note).toBe('phone lost, identity confirmed in person');
    expect(row?.oldValue).toMatchObject({ totpEnabled: true });
    expect(row?.newValue).toMatchObject({ totpEnabled: false, recoveryCodesCleared: 10, sessionsRevoked: 1 });
    expect(JSON.stringify(row, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v))).not.toContain(secret);
  });

  it('an administrator cannot reset their own 2FA', async () => {
    const res = await call('POST', `/admin/users/${admin.id}/totp/reset`, {
      token: admin.token,
      body: { reason: 'should fail' },
      idempotent: true,
    });
    expect(res.status).toBe(422);
    expect(res.body.error?.code).toBe('CANNOT_TARGET_SELF');
  });
});
