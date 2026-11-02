import { createHmac, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createActiveFile, day, post, readAdvances, setupHarness, type Actor, type Harness, type Res } from './support/moneyHarness.js';

// The lighter safeguard that replaced 2FA (client, 2026-10): high-risk
// actions are confirmed by re-typing one's own current password. The suite
// runs with CONFIRM_PASSWORD_FOR_SENSITIVE_ACTIONS=false (setup-env.ts);
// this file turns it on before the app (and its env) is imported.
process.env['CONFIRM_PASSWORD_FOR_SENSITIVE_ACTIONS'] = 'true';

const PASSWORD = 'Doğru-Parola-2026!';
// Distinctive, so a leak anywhere is unmistakable.
const WRONG = 'yanlis-SIFRE-sizinti-izi-7319';

let h: Harness;
let admin: Actor;
let logLines: string[];
const victimIds: string[] = [];
const PLAN = { planType: 'EQUAL' as const, count: 3, intervalType: 'MONTHLY' as const, firstDueDate: day(10) };

beforeAll(async () => {
  h = await setupHarness('PWCONFIRM');
  const { hashPassword } = await import('../src/security/password.js');
  const { signAccessToken } = await import('../src/security/jwt.js');
  const hash = await hashPassword(PASSWORD);
  await h.prisma.user.updateMany({ where: { id: { in: [h.accounting.id, h.gm.id, h.agent.id] } }, data: { passwordHash: hash } });
  await h.prisma.userPermission.create({ data: { userId: h.gm.id, permission: 'COLLECTION_CANCEL', grantedBy: h.gm.id } });
  // Change requests: the request kind is authorized before the password.
  await h.prisma.userPermission.create({ data: { userId: h.accounting.id, permission: 'DUE_DATE_CHANGE', grantedBy: h.gm.id } });

  const adminUser = await h.prisma.user.create({
    data: { email: `${h.tag.toLowerCase()}-admin@example.com`, passwordHash: hash, fullName: `${h.tag} admin`, role: 'SYSTEM_ADMIN' },
  });
  const session = await h.prisma.session.create({
    data: { userId: adminUser.id, refreshTokenHash: `${h.tag}-admin-${randomUUID()}`, familyId: randomUUID(), expiresAt: new Date(Date.now() + 3_600_000) },
  });
  admin = {
    id: adminUser.id,
    sessionId: session.id,
    token: await signAccessToken({ sub: adminUser.id, role: 'SYSTEM_ADMIN', branchId: null, sessionId: session.id }),
  };

  // Every log line the API writes, after pino's redaction — the same bytes
  // that would reach stdout.
  const pino = (await import('pino')).default;
  const { logger } = await import('../src/observability/logger.js');
  const stream = (logger as unknown as Record<symbol, { write: (line: string) => unknown }>)[pino.symbols.streamSym];
  if (!stream) throw new Error('pino stream not found');
  logLines = [];
  const original = stream.write.bind(stream);
  vi.spyOn(stream, 'write').mockImplementation((line: string) => {
    logLines.push(String(line));
    return original(line);
  });
}, 60_000);

beforeEach(async () => {
  await h.freshCustomer();
  await h.resetRateLimits(); // also clears rl:password-confirm:*
});

afterAll(async () => {
  vi.restoreAllMocks();
  await h.prisma.userPermission.deleteMany({ where: { userId: { in: [h.accounting.id, h.agent.id] }, grantedBy: admin.id } });
  await h.prisma.idempotencyRecord.deleteMany({ where: { userId: admin.id } });
  await h.prisma.session.deleteMany({ where: { userId: admin.id } });
  await h.prisma.session.deleteMany({ where: { userId: { in: victimIds } } });
  await h.prisma.user.deleteMany({ where: { id: { in: [admin.id, ...victimIds] } } });
  await h.close();
}, 60_000);

const failedConfirmations = (actor: Actor): Promise<number> =>
  h.prisma.auditLog.count({ where: { userId: actor.id, action: 'auth.password_confirmation_failed' } });

const collectionOf = async (fileId: string, amount = '30000'): Promise<string> => {
  const res = await post(h, h.agent, fileId, { amount });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body['id'] as string;
};

const cancel = (collectionId: string, extra: Record<string, unknown> = {}, key?: string): Promise<Res> =>
  h.call(h.accounting, 'POST', `/collections/${collectionId}/cancel`, { reason: 'yanlış dosyaya girilmiş', ...extra }, key);

describe('every sensitive route asks for the password', () => {
  // Bodies need not be valid: the confirmation runs before body validation
  // and before any business rule — params only have to be well-formed.
  const someId = randomUUID();
  const routes = (): Array<{ name: string; actor: Actor; path: string; body: Record<string, unknown> }> => [
    { name: 'cancel collection', actor: h.accounting, path: `/collections/${someId}/cancel`, body: { reason: 'probe probe probe' } },
    { name: 'correct collection', actor: h.accounting, path: `/files/${someId}/collections/${someId}/correct`, body: {} },
    { name: 'issue refund', actor: h.accounting, path: '/refunds', body: {} },
    { name: 'apply advance', actor: h.accounting, path: '/advances/apply', body: {} },
    {
      name: 'post with an OFFSET remainder',
      actor: h.accounting,
      path: `/files/${someId}/collections`,
      body: { remainderDisposition: { kind: 'OFFSET', targetFileId: someId } },
    },
    { name: 'cancel / close file', actor: h.accounting, path: `/files/${someId}/cancel`, body: {} },
    { name: 'grant permission', actor: admin, path: `/admin/users/${h.accounting.id}/permissions`, body: { permission: 'FILE_CLOSE', reason: 'probe' } },
    { name: 'grant missing permissions', actor: admin, path: `/admin/users/${h.accounting.id}/permissions/grant-missing`, body: { reason: 'probe' } },
    { name: 'revoke permission', actor: admin, path: `/admin/users/${h.accounting.id}/permissions/REFUND_ISSUE/revoke`, body: { reason: 'probe' } },
    { name: 'change role/branch', actor: admin, path: `/admin/users/${h.agent.id}/access`, body: { role: 'GENERAL_MANAGER', reason: 'probe' } },
    { name: 'reset password', actor: admin, path: `/admin/users/${h.agent.id}/password-reset`, body: { reason: 'probe' } },
    { name: 'deactivate user', actor: admin, path: `/admin/users/${h.agent.id}/deactivate`, body: { reason: 'probe' } },
    { name: 'file a change request', actor: h.accounting, path: `/files/${someId}/change-requests`, body: { kind: 'DUE_DATE_CHANGE' } },
    { name: 'approve a change request', actor: h.gm, path: `/change-requests/${someId}/approve`, body: {} },
  ];

  const NAMES = [
    'cancel collection',
    'correct collection',
    'issue refund',
    'apply advance',
    'post with an OFFSET remainder',
    'cancel / close file',
    'grant permission',
    'grant missing permissions',
    'revoke permission',
    'change role/branch',
    'reset password',
    'deactivate user',
    'file a change request',
    'approve a change request',
  ];

  it('the table covers every route', () => {
    expect(routes().map((r) => r.name)).toEqual(NAMES);
  });

  it.each(NAMES)('%s: no password → 403 PASSWORD_CONFIRMATION_REQUIRED, nothing done, no failure counted', async (name) => {
    const route = routes().find((r) => r.name === name);
    if (!route) throw new Error(name);
    const before = await failedConfirmations(route.actor);
    for (const body of [route.body, { ...route.body, confirmPassword: '' }]) {
      const res = await h.call(route.actor, 'POST', route.path, body);
      expect(res.status, `${name}: ${JSON.stringify(res.body)}`).toBe(403);
      expect(res.body.error?.code).toBe('PASSWORD_CONFIRMATION_REQUIRED');
    }
    expect(await failedConfirmations(route.actor)).toBe(before);
    // Nothing happened to the targets of the admin routes.
    expect(await h.prisma.user.findUniqueOrThrow({ where: { id: h.agent.id } })).toMatchObject({ isActive: true, role: 'COLLECTION_AGENT', mustChangePassword: false });
    expect(await h.prisma.userPermission.count({ where: { userId: h.accounting.id, permission: 'FILE_CLOSE' } })).toBe(0);
  });

  it('an ordinary post (no OFFSET) needs no password; a branch-staff OFFSET is refused on role, not asked for one', async () => {
    const file = await createActiveFile(h, '90000', PLAN);
    expect((await post(h, h.accounting, file.fileId, { amount: '10000' })).status).toBe(201);

    const target = await createActiveFile(h, '90000', PLAN);
    const res = await post(h, h.agent, file.fileId, { amount: '90000', remainderDisposition: { kind: 'OFFSET', targetFileId: target.fileId } });
    expect(res.status).toBe(403);
    expect(res.body.error?.code).toBe('ROLE_NOT_ELIGIBLE');
  });
});

describe('the right password', () => {
  it('cancels the collection; no failure is recorded', async () => {
    const file = await createActiveFile(h, '90000', PLAN);
    const id = await collectionOf(file.fileId);
    const before = await failedConfirmations(h.accounting);
    const res = await cancel(id, { confirmPassword: PASSWORD });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await h.prisma.collection.findUniqueOrThrow({ where: { id } })).cancelledById).toBe(h.accounting.id);
    expect(await failedConfirmations(h.accounting)).toBe(before);
  });

  it('works on the other financial routes and on the admin routes', async () => {
    // Refund and apply advance, funded by a banked overpayment.
    const source = await createActiveFile(h, '30000', { ...PLAN, count: 1 });
    const paid = await post(h, h.agent, source.fileId, { amount: '40000', remainderDisposition: { kind: 'ADVANCE' } });
    const advance = (await readAdvances(h)).find((a) => a.sourceCollectionId === paid.body['id']);
    if (!advance) throw new Error('no advance');
    const refund = await h.call(h.accounting, 'POST', '/refunds', {
      customerId: h.customer.id,
      fileId: source.fileId,
      amount: '1000',
      currency: 'TRY',
      reason: 'fazla ödeme iadesi',
      method: 'CASH',
      confirmPassword: PASSWORD,
    });
    expect(refund.status, JSON.stringify(refund.body)).toBe(201);
    const target = await createActiveFile(h, '50000', { ...PLAN, count: 1 });
    const applied = await h.call(h.gm, 'POST', '/advances/apply', { advanceId: advance.id, fileId: target.fileId, amount: '1000', confirmPassword: PASSWORD });
    expect(applied.status, JSON.stringify(applied.body)).toBe(201);

    // A strict admin schema (changeUserAccessSchema) is not tripped by the
    // field: it is removed before validation.
    const grant = await h.call(admin, 'POST', `/admin/users/${h.accounting.id}/permissions`, {
      permission: 'FILE_CLOSE',
      reason: 'muhasebe kapanış yetkisi',
      confirmPassword: PASSWORD,
    });
    expect(grant.status, JSON.stringify(grant.body)).toBe(200);
    // A throwaway account: deactivation ends its sessions.
    const victim = await h.prisma.user.create({
      data: { email: `${h.tag.toLowerCase()}-victim@example.com`, passwordHash: 'x', fullName: `${h.tag} victim`, role: 'COLLECTION_AGENT', branchId: h.branch.id },
    });
    victimIds.push(victim.id);
    const deactivate = await h.call(admin, 'POST', `/admin/users/${victim.id}/deactivate`, { reason: 'test pasifleştirme', confirmPassword: PASSWORD });
    expect(deactivate.status, JSON.stringify(deactivate.body)).toBe(200);
    expect((await h.prisma.user.findUniqueOrThrow({ where: { id: victim.id } })).isActive).toBe(false);
  });
});

describe('a wrong password', () => {
  it('403 PASSWORD_CONFIRMATION_FAILED, nothing cancelled, one security event naming the action', async () => {
    const file = await createActiveFile(h, '90000', PLAN);
    const id = await collectionOf(file.fileId);
    const before = await failedConfirmations(h.accounting);
    const res = await cancel(id, { confirmPassword: WRONG });
    expect(res.status).toBe(403);
    expect(res.body.error?.code).toBe('PASSWORD_CONFIRMATION_FAILED');
    expect((await h.prisma.collection.findUniqueOrThrow({ where: { id } })).cancelledAt).toBeNull();
    expect(await failedConfirmations(h.accounting)).toBe(before + 1);
    const [event] = await h.prisma.auditLog.findMany({
      where: { userId: h.accounting.id, action: 'auth.password_confirmation_failed' },
      orderBy: { id: 'desc' },
      take: 1,
    });
    expect(event).toMatchObject({ entityType: 'User', entityId: h.accounting.id });
    expect(event?.note).toContain('collection.cancel');
    expect(event?.requestId).toBeTruthy();
  });

  it('the failed attempt does not burn the Idempotency-Key: a retry with the right password succeeds', async () => {
    const file = await createActiveFile(h, '90000', PLAN);
    const id = await collectionOf(file.fileId);
    const key = `${h.tag}-${randomUUID()}`;
    expect((await cancel(id, { confirmPassword: WRONG }, key)).status).toBe(403);
    expect((await cancel(id, { confirmPassword: PASSWORD }, key)).status).toBe(200);
  });
});

describe('rate limit: 5 wrong confirmations per 15 minutes per user', () => {
  it('the 6th attempt is 429 even with the right password; correct ones in between do not count', async () => {
    const file = await createActiveFile(h, '90000', PLAN);
    const id = await collectionOf(file.fileId);

    for (let i = 0; i < 4; i++) {
      expect((await cancel(id, { confirmPassword: WRONG })).body.error?.code).toBe('PASSWORD_CONFIRMATION_FAILED');
    }
    // A correct confirmation gives its attempt back (the action itself then
    // fails on a business rule — still not a guess).
    const other = await collectionOf(file.fileId, '10000');
    expect((await cancel(other, { confirmPassword: PASSWORD })).status).toBe(200);
    expect((await cancel(other, { confirmPassword: PASSWORD })).body.error?.code).toBe('COLLECTION_ALREADY_CANCELLED');

    expect((await cancel(id, { confirmPassword: WRONG })).body.error?.code).toBe('PASSWORD_CONFIRMATION_FAILED'); // 5th failure

    const locked = await fetch(`${h.baseUrl}/collections/${id}/cancel`, {
      method: 'POST',
      headers: { authorization: `Bearer ${h.accounting.token}`, 'content-type': 'application/json', 'idempotency-key': `${h.tag}-${randomUUID()}` },
      body: JSON.stringify({ reason: 'yanlış dosyaya girilmiş', confirmPassword: PASSWORD }),
    });
    expect(locked.status).toBe(429);
    expect(((await locked.json()) as { error: { code: string } }).error.code).toBe('PASSWORD_CONFIRMATION_RATE_LIMITED');
    const retryAfter = Number(locked.headers.get('retry-after'));
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(15 * 60);
    expect((await h.prisma.collection.findUniqueOrThrow({ where: { id } })).cancelledAt).toBeNull();

    // Per user: another user is not affected.
    const gmCancel = await h.call(h.gm, 'POST', `/collections/${id}/cancel`, { reason: 'genel müdür iptali', confirmPassword: WRONG });
    expect(gmCancel.body.error?.code).toBe('PASSWORD_CONFIRMATION_FAILED');
  });
});

describe('the password never leaves the request', () => {
  // The idempotency request hash, recomputed the way the middleware does
  // it, over the body WITHOUT confirmPassword.
  const stable = (value: Record<string, string>): string =>
    `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${JSON.stringify(value[k])}`)
      .join(',')}}`;

  it('not in logs, audit rows or idempotency records — and the request hash is taken without it', async () => {
    const file = await createActiveFile(h, '90000', PLAN);
    const id = await collectionOf(file.fileId);
    const startedAt = new Date();
    logLines.length = 0;

    expect((await cancel(id, { confirmPassword: WRONG })).status).toBe(403);
    const key = `${h.tag}-${randomUUID()}`;
    const reason = 'yanlış dosyaya girilmiş';
    expect((await h.call(h.accounting, 'POST', `/collections/${id}/cancel`, { reason, confirmPassword: PASSWORD }, key)).status).toBe(200);
    await h.call(admin, 'POST', `/admin/users/${h.agent.id}/password-reset`, { reason: 'unutulan şifre', confirmPassword: WRONG });

    expect(logLines.length).toBeGreaterThan(0); // the failure is logged — without the password
    for (const secret of [WRONG, PASSWORD]) {
      expect(logLines.filter((l) => l.includes(secret))).toEqual([]);
      expect(logLines.filter((l) => l.includes('confirmPassword'))).toEqual([]);
    }

    const audit = await h.prisma.auditLog.findMany({ where: { occurredAt: { gte: startedAt } } });
    expect(audit.length).toBeGreaterThan(0);
    const auditText = JSON.stringify(audit, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v));
    for (const secret of [WRONG, PASSWORD, 'confirmPassword']) expect(auditText).not.toContain(secret);

    const records = await h.prisma.idempotencyRecord.findMany({ where: { userId: { in: [h.accounting.id, admin.id] }, createdAt: { gte: startedAt } } });
    const recordsText = JSON.stringify(records);
    for (const secret of [WRONG, PASSWORD, 'confirmPassword']) expect(recordsText).not.toContain(secret);

    const record = records.find((r) => r.key === key);
    const expectedHash = createHmac('sha256', Buffer.from(process.env['BLIND_INDEX_KEY'] ?? '', 'base64'))
      .update(`idempotency-request:v1:POST:/collections/${id}/cancel:${stable({ reason })}`)
      .digest('hex');
    expect(record?.requestHash).toBe(expectedHash);
  });
});

describe('the web learns the setting with the session', () => {
  it('login returns user.confirmPasswordForSensitiveActions = true', async () => {
    const user = await h.prisma.user.findUniqueOrThrow({ where: { id: h.accounting.id } });
    const res = await fetch(`${h.baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: user.email, password: PASSWORD }),
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { user: Record<string, unknown> }).user['confirmPasswordForSensitiveActions']).toBe(true);
  });
});

// Change requests (client, 2026-11-01): filing one and approving one are
// confirmed with the user's own password; rejecting needs only a note.
describe('change requests', () => {
  it('a wrong password files nothing (403, counted); the right one files the request; rejecting needs no password', async () => {
    const file = await createActiveFile(h, '90000', PLAN);
    await h.prisma.userPermission.create({ data: { userId: h.accounting.id, permission: 'DEBT_REDUCE', grantedBy: h.gm.id } });
    // Someone must be able to approve it (§34 — else 409 NO_APPROVER_AVAILABLE).
    await h.prisma.userPermission.create({ data: { userId: h.gm.id, permission: 'DEBT_REDUCE_APPROVE', grantedBy: h.gm.id } });
    const body = { kind: 'DEBT_REDUCTION', basePlanId: file.planId, payload: { amountKurus: '1000' }, reason: 'Hasta indirim talep etti, onaya sunuldu' };
    const before = await failedConfirmations(h.accounting);
    const wrong = await h.call(h.accounting, 'POST', `/files/${file.fileId}/change-requests`, { ...body, confirmPassword: WRONG });
    expect(wrong.status).toBe(403);
    expect(wrong.body.error?.code).toBe('PASSWORD_CONFIRMATION_FAILED');
    expect(await failedConfirmations(h.accounting)).toBe(before + 1);
    expect(await h.prisma.changeRequest.count({ where: { fileId: file.fileId } })).toBe(0);

    const right = await h.call(h.accounting, 'POST', `/files/${file.fileId}/change-requests`, { ...body, confirmPassword: PASSWORD });
    expect(right.status, JSON.stringify(right.body)).toBe(201);
    const requestId = (right.body['request'] as { id: string }).id;

    const wrongApprove = await h.call(h.gm, 'POST', `/change-requests/${requestId}/approve`, { confirmPassword: WRONG });
    expect(wrongApprove.status).toBe(403);
    expect((await h.prisma.changeRequest.findUniqueOrThrow({ where: { id: requestId } })).status).toBe('PENDING');
    const rejected = await h.call(h.gm, 'POST', `/change-requests/${requestId}/reject`, { decisionNote: 'İndirim uygun görülmedi' });
    expect(rejected.status, JSON.stringify(rejected.body)).toBe(200);
  });
});
