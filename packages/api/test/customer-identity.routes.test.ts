import { randomUUID } from 'node:crypto';

import { phoneKey } from '@alacak-takip/domain';
import type { Role } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { uniqueTestPhone, uniqueTestTckn, uniqueTestVkn } from './support/identity.js';
import { setupHarness, type Actor, type Harness } from './support/moneyHarness.js';

// §13.1 customer identity & single-branch rule (client, 2026-10):
//   - TCKN, VKN and the primary phone identify at most one live customer,
//     the phone compared by number, not by spelling;
//   - a branch that is not the customer's home branch is refused the
//     duplicate profile, and works the existing one only once ACCOUNTING /
//     GENERAL_MANAGER grants it access (CustomerBranchAccess);
//   - files open only in the home branch or a granted branch.
//
// Fixtures live in this suite's own branches, not the harness branch: a
// grant is never deleted (trigger), so its customer and branch stay in the
// test database like the audit rows that reference them.

let h: Harness;
let branchA: string; // home branch
let branchB: string; // the branch the patient walks into
let branchC: string; // a third branch, never granted
let managerA: Actor;
let managerB: Actor;
let agentB: Actor; // named on the grant
let otherAgentB: Actor; // same branch, not named
let gm: Actor;

const ADDRESS = 'Cumhuriyet Mah. Test Sok. No:1, Esenyurt/İstanbul';

const makeActor = async (role: Role, name: string, branchId: string | null): Promise<Actor> => {
  const { signAccessToken } = await import('../src/security/jwt.js');
  const user = await h.prisma.user.create({
    data: { email: `${h.tag.toLowerCase()}-${name}@example.com`, passwordHash: 'x', fullName: `${h.tag} ${name}`, role, branchId },
  });
  const now = new Date();
  const session = await h.prisma.session.create({
    data: { userId: user.id, refreshTokenHash: `${h.tag}-${name}-${randomUUID()}`, familyId: randomUUID(), expiresAt: new Date(now.getTime() + 3_600_000) },
  });
  return { id: user.id, sessionId: session.id, token: await signAccessToken({ sub: user.id, role, branchId, sessionId: session.id }) };
};

let seq = 0;
const individual = (branchId: string, overrides: Record<string, unknown> = {}) => ({
  customerNo: `${h.tag}-I${++seq}`,
  type: 'INDIVIDUAL',
  fullName: `${h.tag} Hasta ${seq}`,
  phone: uniqueTestPhone(),
  nationalId: uniqueTestTckn(),
  address: ADDRESS,
  branchId,
  ...overrides,
});

const register = async (actor: Actor, body: Record<string, unknown>): Promise<string> => {
  const res = await h.call(actor, 'POST', '/customers', body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body['id'] as string;
};

const openFile = (actor: Actor, customerId: string, branchId: string) =>
  h.call(actor, 'POST', '/files', { customerId, branchId, type: 'TEDAVI', currency: 'TRY', totalAmount: '100000' });

const grant = (actor: Actor, customerId: string, body: Record<string, unknown>) =>
  h.call(actor, 'POST', `/customers/${customerId}/branch-access`, { reason: 'Hasta Şube B’de tedaviye başlıyor', ...body });

const revoke = (actor: Actor, customerId: string, accessId: string) =>
  h.call(actor, 'POST', `/customers/${customerId}/branch-access/${accessId}/revoke`, { reason: 'Tedavi tamamlandı' });

beforeAll(async () => {
  h = await setupHarness('IDENT');
  branchA = (await h.prisma.branch.create({ data: { code: `${h.tag}-A`, name: `${h.tag} Şube A` } })).id;
  branchB = (await h.prisma.branch.create({ data: { code: `${h.tag}-BB`, name: `${h.tag} Şube B` } })).id;
  branchC = (await h.prisma.branch.create({ data: { code: `${h.tag}-C`, name: `${h.tag} Şube C` } })).id;
  managerA = await makeActor('BRANCH_MANAGER', 'mgr-a', branchA);
  managerB = await makeActor('BRANCH_MANAGER', 'mgr-b', branchB);
  agentB = await makeActor('COLLECTION_AGENT', 'agent-b', branchB);
  otherAgentB = await makeActor('COLLECTION_AGENT', 'agent-b2', branchB);
  gm = await makeActor('GENERAL_MANAGER', 'gm', null);
}, 120_000);

afterAll(async () => {
  await h.close();
}, 60_000);

describe('phone key: SQL customer_phone_key() and domain phoneKey() agree', () => {
  it.each([
    '05321234567',
    '0532 123 45 67',
    '0 (532) 123-45-67',
    '5321234567',
    '+905321234567',
    '+90 532 123 45 67',
    '905321234567',
    '00905321234567',
    '0212 444 10 13',
    '+44 20 7946 0958',
    '0044 20 7946 0958',
    '123456789',
    '1234567890123',
    ' - ',
  ])('%s', async (spelling) => {
    const [row] = await h.prisma.$queryRaw<Array<{ key: string | null }>>`SELECT customer_phone_key(${spelling}) AS key`;
    expect(row?.key ?? null).toBe(phoneKey(spelling));
  });
});

describe('identity uniqueness', () => {
  it('another branch registering the same phone in another spelling gets 409, with where the profile lives — not the profile', async () => {
    const body = individual(branchA, { phone: `0${uniqueTestPhone()}` }); // "05xxxxxxxxx"
    const existingId = await register(managerA, body);
    const existing = await h.prisma.customer.findUniqueOrThrow({ where: { id: existingId } });

    const res = await h.call(managerB, 'POST', '/customers', individual(branchB, { phone: `+90 ${body.phone.slice(1)}` }));
    expect(res.status).toBe(409);
    expect(res.body.error?.code).toBe('CUSTOMER_ALREADY_EXISTS');
    const details = (res.body.error as { details?: Record<string, unknown> }).details;
    expect(details).toEqual({ field: 'phone', customerNo: existing.customerNo, homeBranchName: `${h.tag} Şube A`, customerId: null });
    // Nothing of the other customer leaks: no name, no identity number.
    expect(JSON.stringify(res.body)).not.toContain(existing.fullName);
    expect(JSON.stringify(res.body)).not.toContain(body.nationalId);

    // The refusal is a security event (identity probing is visible).
    const event = await h.prisma.auditLog.findFirst({ where: { action: 'customer.duplicate_blocked', userId: managerB.id, entityId: existingId } });
    expect(event?.note).toContain('phone');
  });

  it('the same TCKN is refused, whatever the phone', async () => {
    const tckn = uniqueTestTckn();
    await register(managerA, individual(branchA, { nationalId: tckn }));
    const res = await h.call(managerB, 'POST', '/customers', individual(branchB, { nationalId: tckn }));
    expect(res.status).toBe(409);
    expect((res.body.error as { details?: { field?: string } }).details?.field).toBe('nationalId');
  });

  it('the same VKN is refused', async () => {
    const vkn = uniqueTestVkn();
    const company = (branchId: string) => {
      const { nationalId: _n, ...rest } = individual(branchId, { type: 'COMPANY', taxNo: vkn });
      return rest;
    };
    await register(managerA, company(branchA));
    const res = await h.call(gm, 'POST', '/customers', company(branchC));
    expect(res.status).toBe(409);
    expect((res.body.error as { details?: { field?: string } }).details?.field).toBe('taxNo');
  });

  it('a duplicate inside the caller’s own scope comes back with the id, so the form can link to it', async () => {
    const body = individual(branchA);
    const id = await register(managerA, body);
    const res = await h.call(managerA, 'POST', '/customers', individual(branchA, { phone: body.phone }));
    expect(res.status).toBe(409);
    expect((res.body.error as { details?: { customerId?: string } }).details?.customerId).toBe(id);
  });

  it('an update cannot take another customer’s phone or TCKN; re-typing one’s own number is not a change', async () => {
    const first = individual(branchA);
    await register(managerA, first);
    const secondId = await register(managerA, individual(branchA));

    const phoneTaken = await h.call(managerA, 'PATCH', `/customers/${secondId}`, { phone: `0${first.phone}` });
    expect(phoneTaken.status).toBe(409);
    // Identity numbers change only by ACCOUNTING / GENERAL_MANAGER
    // (EDIT_CUSTOMER_IDENTITY), so the uniqueness rule is exercised as the GM.
    expect((await h.call(managerA, 'PATCH', `/customers/${secondId}`, { nationalId: first.nationalId })).body.error?.code).toBe('ROLE_NOT_ELIGIBLE');
    const tcknTaken = await h.call(gm, 'PATCH', `/customers/${secondId}`, { nationalId: first.nationalId });
    expect(tcknTaken.status).toBe(409);

    const own = await h.prisma.customer.findUniqueOrThrow({ where: { id: secondId } });
    const retyped = await h.call(managerA, 'PATCH', `/customers/${secondId}`, { phone: `+90 ${own.phone}` });
    expect(retyped.status, JSON.stringify(retyped.body)).toBe(200);
  });

  it('a phone with letters, or too few digits, is a validation error', async () => {
    for (const phone of ['0532 ABC 45 67', '12345', '+90 532']) {
      const res = await h.call(managerA, 'POST', '/customers', individual(branchA, { phone }));
      expect(res.status, phone).toBe(400);
    }
  });

  it('the database refuses a duplicate even when the application check is bypassed', async () => {
    const body = individual(branchA);
    await register(managerA, body);
    await expect(
      h.prisma.customer.create({
        data: { customerNo: `${h.tag}-RAW-${seq++}`, type: 'INDIVIDUAL', fullName: 'Raw', phone: `0090${body.phone}`, branchId: branchB },
      }),
    ).rejects.toMatchObject({ code: 'P2002' });
  });

  it('two branches registering the same person at the same moment: exactly one profile', async () => {
    const tckn = uniqueTestTckn();
    const results = await Promise.all([
      h.call(managerA, 'POST', '/customers', individual(branchA, { nationalId: tckn })),
      h.call(managerB, 'POST', '/customers', individual(branchB, { nationalId: tckn })),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    const loser = results.find((r) => r.status === 409);
    expect(loser?.body.error?.code).toBe('CUSTOMER_ALREADY_EXISTS');
  });
});

describe('single-branch rule and the GM override', () => {
  let customerId: string;
  let accessId: string;

  beforeAll(async () => {
    customerId = await register(managerA, individual(branchA));
  });

  it('before any grant, branch B cannot see the customer or open a file for it', async () => {
    expect((await h.call(managerB, 'GET', `/customers/${customerId}`)).status).toBe(404);
    expect((await openFile(managerB, customerId, branchB)).status).toBe(404);
  });

  it('the GM itself cannot open a file in a branch that has no access', async () => {
    const res = await openFile(gm, customerId, branchB);
    expect(res.status).toBe(422);
    expect(res.body.error?.code).toBe('CUSTOMER_BRANCH_NOT_AUTHORIZED');
  });

  it('branch staff cannot grant access — not even the home branch manager', async () => {
    const res = await grant(managerA, customerId, { branchId: branchB });
    expect(res.status).toBe(403);
    expect(res.body.error?.code).toBe('ROLE_NOT_ELIGIBLE');
  });

  // Not Muhasebe either (§34; client 2026-11-02): granting / revoking branch
  // access is the GENERAL_MANAGER's alone.
  it('ACCOUNTING cannot grant access (403 at the route, nothing written)', async () => {
    const res = await grant(h.accounting, customerId, { branchId: branchB, assignedUserId: agentB.id });
    expect(res.status).toBe(403);
    expect(res.body.error?.code).toBe('ROLE_NOT_ELIGIBLE');
    expect(await h.prisma.customerBranchAccess.count({ where: { customerId } })).toBe(0);
  });

  it('the grant needs a reason, and an assignee of the granted branch', async () => {
    const noReason = await h.call(gm, 'POST', `/customers/${customerId}/branch-access`, { branchId: branchB });
    expect(noReason.status).toBe(400);
    const wrongAssignee = await grant(gm, customerId, { branchId: branchB, assignedUserId: h.agent.id });
    expect(wrongAssignee.status).toBe(422);
    expect(wrongAssignee.body.error?.code).toBe('ASSIGNEE_NOT_IN_BRANCH');
  });

  it('the home branch cannot be granted to itself', async () => {
    const res = await grant(gm, customerId, { branchId: branchA });
    expect(res.status).toBe(422);
    expect(res.body.error?.code).toBe('BRANCH_ACCESS_HOME_BRANCH');
  });

  it('the GM grants branch B, naming its agent; audited in the same transaction', async () => {
    const res = await grant(gm, customerId, { branchId: branchB, assignedUserId: agentB.id });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    accessId = res.body['id'] as string;
    expect(res.body).toMatchObject({ branchId: branchB, branchName: `${h.tag} Şube B`, assignedUserId: agentB.id, revokedAt: null });

    const audit = await h.prisma.auditLog.findFirst({ where: { action: 'customer.branch_access.grant', entityId: customerId } });
    expect(audit?.userId).toBe(gm.id);
    expect(audit?.note).toBe('Hasta Şube B’de tedaviye başlıyor');
    expect(audit?.newValue).toMatchObject({ accessId, branchId: branchB, homeBranchId: branchA });
  });

  it('a second grant to the same branch is refused', async () => {
    const res = await grant(gm, customerId, { branchId: branchB });
    expect(res.status).toBe(409);
    expect(res.body.error?.code).toBe('BRANCH_ACCESS_ALREADY_GRANTED');
  });

  it('branch B now sees the profile: its manager, the named agent — not other agents', async () => {
    expect((await h.call(managerB, 'GET', `/customers/${customerId}`)).status).toBe(200);
    expect((await h.call(agentB, 'GET', `/customers/${customerId}`)).status).toBe(200);
    expect((await h.call(otherAgentB, 'GET', `/customers/${customerId}`)).status).toBe(404);

    const list = await h.call(managerB, 'GET', `/customers?q=${encodeURIComponent(`${h.tag} Hasta`)}&pageSize=100`);
    expect((list.body['items'] as Array<{ id: string }>).map((c) => c.id)).toContain(customerId);

    const access = await h.call(managerB, 'GET', `/customers/${customerId}/branch-access`);
    expect(access.status).toBe(200);
    expect(access.body['homeBranch']).toEqual({ id: branchA, name: `${h.tag} Şube A` });
  });

  it('branch B opens its own file; branch C (never granted) still cannot', async () => {
    const own = await openFile(managerB, customerId, branchB);
    expect(own.status, JSON.stringify(own.body)).toBe(201);
    expect(own.body['branchId']).toBe(branchB);
    expect((await openFile(gm, customerId, branchC)).body.error?.code).toBe('CUSTOMER_BRANCH_NOT_AUTHORIZED');
  });

  it('branch A does not see branch B’s file (file scope is unchanged)', async () => {
    const files = await h.call(managerA, 'GET', `/files?customerId=${customerId}`);
    const items = (files.body['items'] as Array<{ branchId: string }> | undefined) ?? [];
    expect(items.every((f) => f.branchId === branchA)).toBe(true);
  });

  it('branch B may correct the profile but not take it over', async () => {
    const edit = await h.call(managerB, 'PATCH', `/customers/${customerId}`, { address: 'Yeni Adres Mah. No:2, Avcılar/İstanbul', branchId: branchA });
    expect(edit.status, JSON.stringify(edit.body)).toBe(200); // branchId sent back unchanged is not a move
    const takeover = await h.call(managerB, 'PATCH', `/customers/${customerId}`, { branchId: branchB });
    expect(takeover.status).toBe(403);
    expect(takeover.body.error?.code).toBe('SHARED_CUSTOMER_HOME_LOCKED');
    const after = await h.prisma.customer.findUniqueOrThrow({ where: { id: customerId } });
    expect(after.branchId).toBe(branchA);
    expect(after.address).toBe('Yeni Adres Mah. No:2, Avcılar/İstanbul');
  });

  it('ACCOUNTING cannot revoke access (403)', async () => {
    const res = await revoke(h.accounting, customerId, accessId);
    expect(res.status).toBe(403);
    expect(res.body.error?.code).toBe('ROLE_NOT_ELIGIBLE');
  });

  it('access cannot be revoked while branch B still has an open file', async () => {
    const res = await revoke(gm, customerId, accessId);
    expect(res.status).toBe(422);
    expect(res.body.error?.code).toBe('BRANCH_ACCESS_IN_USE');
  });

  it('once B’s files are closed, revoking works, is audited, and B loses the profile', async () => {
    await h.prisma.receivableFile.updateMany({ where: { customerId, branchId: branchB }, data: { status: 'CANCELLED', closedAt: new Date() } });
    const res = await revoke(gm, customerId, accessId);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body['revokeReason']).toBe('Tedavi tamamlandı');
    expect(res.body['revokedAt']).not.toBeNull();
    expect(await h.prisma.auditLog.count({ where: { action: 'customer.branch_access.revoke', entityId: customerId } })).toBe(1);

    expect((await h.call(managerB, 'GET', `/customers/${customerId}`)).status).toBe(404);
    expect((await openFile(managerB, customerId, branchB)).status).toBe(404);
    expect((await revoke(gm, customerId, accessId)).body.error?.code).toBe('BRANCH_ACCESS_ALREADY_REVOKED');

    // History stays: ACCOUNTING (read-only) sees the revoked grant; branch staff only active ones.
    const history = await h.call(h.accounting, 'GET', `/customers/${customerId}/branch-access`);
    expect((history.body['grants'] as unknown[]).length).toBe(1);
    const home = await h.call(managerA, 'GET', `/customers/${customerId}/branch-access`);
    expect((home.body['grants'] as unknown[]).length).toBe(0);
  });

  it('a grant row can be neither deleted nor rewritten (database trigger)', async () => {
    await expect(h.prisma.customerBranchAccess.delete({ where: { id: accessId } })).rejects.toThrow(/append-only/);
    await expect(h.prisma.customerBranchAccess.update({ where: { id: accessId }, data: { revokeReason: 'rewritten' } })).rejects.toThrow(/cannot change/);
  });

  it('granting again after a revoke opens a new grant; two at once yield one', async () => {
    const results = await Promise.all([grant(gm, customerId, { branchId: branchB }), grant(gm, customerId, { branchId: branchB })]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await h.prisma.customerBranchAccess.count({ where: { customerId, branchId: branchB } })).toBe(2);
    expect(await h.prisma.customerBranchAccess.count({ where: { customerId, branchId: branchB, revokedAt: null } })).toBe(1);
  });

  it('moving the home branch to a granted branch closes that grant in the same transaction', async () => {
    const res = await h.call(gm, 'PATCH', `/customers/${customerId}`, { branchId: branchB, assignedUserId: agentB.id });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await h.prisma.customerBranchAccess.count({ where: { customerId, revokedAt: null } })).toBe(0);
    expect((await h.call(managerB, 'GET', `/customers/${customerId}`)).status).toBe(200);
  });

  it('a branch that was ever granted access cannot be deleted, even with the grant revoked', async () => {
    // No users, customers or files — only a (revoked) grant in its history.
    const branchD = (await h.prisma.branch.create({ data: { code: `${h.tag}-D`, name: `${h.tag} Şube D` } })).id;
    const granted = await grant(gm, customerId, { branchId: branchD });
    expect(granted.status, JSON.stringify(granted.body)).toBe(201);
    expect((await revoke(gm, customerId, granted.body['id'] as string)).status).toBe(200);

    const res = await h.call(gm, 'DELETE', `/admin/branches/${branchD}`, { reason: 'deneme' });
    expect(res.status).toBe(422);
    expect(res.body.error?.code).toBe('BRANCH_NOT_EMPTY');
  });
});
