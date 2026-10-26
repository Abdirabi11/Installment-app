import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { setupHarness, type Actor, type Harness } from './support/moneyHarness.js';
import { uniqueTestPhone, uniqueTestTckn } from './support/identity.js';

// Şube Yönetimi — /admin/branches, MANAGE_BRANCHES (SYSTEM_ADMIN and
// GENERAL_MANAGER). The harness branch has users and a customer, so it is
// the "not empty" case; fresh branches made here are the empty ones.
let h: Harness;
let gm: Actor;
let admin: Actor;
const made: string[] = []; // branch ids this suite created
const madeCustomers: string[] = [];

const code = (): string => `T${randomUUID().slice(0, 8).toUpperCase()}`;

beforeAll(async () => {
  h = await setupHarness('BRAN');
  const { signAccessToken } = await import('../src/security/jwt.js');
  const make = async (role: 'GENERAL_MANAGER' | 'SYSTEM_ADMIN', name: string): Promise<Actor> => {
    const user = await h.prisma.user.create({
      data: { email: `${h.tag.toLowerCase()}-${name}@example.com`, passwordHash: 'x', fullName: `${h.tag} ${name}`, role },
    });
    const session = await h.prisma.session.create({
      data: { userId: user.id, refreshTokenHash: `${h.tag}-${name}-${randomUUID()}`, familyId: randomUUID(), expiresAt: new Date(Date.now() + 3_600_000), mfaAt: new Date() },
    });
    return { id: user.id, sessionId: session.id, token: await signAccessToken({ sub: user.id, role, branchId: null, sessionId: session.id, mfa: true }) };
  };
  gm = await make('GENERAL_MANAGER', 'gm');
  admin = await make('SYSTEM_ADMIN', 'admin');
}, 120_000);

afterAll(async () => {
  await h.prisma.customer.deleteMany({ where: { id: { in: madeCustomers } } });
  await h.prisma.branch.deleteMany({ where: { id: { in: made } } });
  const ids = [gm, admin].map((a) => a.id);
  await h.prisma.session.deleteMany({ where: { userId: { in: ids } } });
  await h.prisma.user.deleteMany({ where: { id: { in: ids } } });
  await h.close();
}, 60_000);

const create = async (actor: Actor, c = code(), name = 'Test Şubesi') => {
  const res = await h.call(actor, 'POST', '/admin/branches', { code: c, name, reason: 'yeni şube açıldı' });
  if (res.status === 201) made.push(res.body['id'] as string);
  return res;
};
const audit = (action: string, entityId: string) => h.prisma.auditLog.findMany({ where: { action, entityId } });

describe('creating and editing branches', () => {
  it('SYSTEM_ADMIN creates a branch: code upper-cased, empty counts, audited with the reason', async () => {
    const c = code();
    const res = await create(admin, c.toLowerCase(), '  Esenyurt Şubesi ');
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ code: c, name: 'Esenyurt Şubesi', isActive: true, userCount: 0, customerCount: 0, fileCount: 0 });
    const [row, ...more] = await audit('branch.create', res.body['id'] as string);
    expect(more).toHaveLength(0);
    expect(row).toMatchObject({ userId: admin.id, note: 'yeni şube açıldı', newValue: { code: c, name: 'Esenyurt Şubesi' } });
  });

  it('refuses a code already in use', async () => {
    const c = code();
    expect((await create(gm, c)).status).toBe(201);
    const dup = await create(gm, c.toLowerCase());
    expect(dup.status).toBe(422);
    expect(dup.body.error?.code).toBe('BRANCH_CODE_TAKEN');
  });

  it('GENERAL_MANAGER renames a branch, audited with old and new; the same values again change nothing', async () => {
    const created = await create(gm);
    const id = created.body['id'] as string;
    const res = await h.call(gm, 'PATCH', `/admin/branches/${id}`, { name: 'Yeni Adı Şubesi', reason: 'tabela değişti' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ id, name: 'Yeni Adı Şubesi' });
    const [row] = await audit('branch.update', id);
    expect(row).toMatchObject({ userId: gm.id, note: 'tabela değişti', oldValue: { name: 'Test Şubesi' }, newValue: { name: 'Yeni Adı Şubesi' } });

    expect((await h.call(gm, 'PATCH', `/admin/branches/${id}`, { name: 'Yeni Adı Şubesi', reason: 'tekrar' })).status).toBe(200);
    expect(await audit('branch.update', id)).toHaveLength(1);
  });

  it('lists branches with their user, customer and file counts', async () => {
    const res = await h.call(gm, 'GET', '/admin/branches');
    expect(res.status).toBe(200);
    const mine = (res.body['items'] as Array<{ id: string; userCount: number; customerCount: number }>).find((b) => b.id === h.branch.id);
    expect(mine?.userCount).toBeGreaterThanOrEqual(2); // harness agent + manager
    expect(mine?.customerCount).toBeGreaterThanOrEqual(1);
  });
});

describe('deleting branches', () => {
  it('deletes an empty branch and audits it', async () => {
    const created = await create(admin);
    const id = created.body['id'] as string;
    const res = await h.call(gm, 'DELETE', `/admin/branches/${id}`, { reason: 'yanlışlıkla açılmıştı' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await h.prisma.branch.findUnique({ where: { id } })).toBeNull();
    const [row] = await audit('branch.delete', id);
    expect(row).toMatchObject({ userId: gm.id, note: 'yanlışlıkla açılmıştı', oldValue: { name: 'Test Şubesi' } });
  });

  it('refuses a branch with users and customers, and leaves it untouched', async () => {
    const res = await h.call(admin, 'DELETE', `/admin/branches/${h.branch.id}`, { reason: 'deneme' });
    expect(res.status).toBe(422);
    expect(res.body.error?.code).toBe('BRANCH_NOT_EMPTY');
    expect(res.body.error?.message).toMatch(/user\(s\).*customer\(s\).*file\(s\)/);
    expect(await h.prisma.branch.findUnique({ where: { id: h.branch.id } })).not.toBeNull();
    expect(await audit('branch.delete', h.branch.id)).toHaveLength(0);
  });

  it('refuses a branch whose only content is one customer (no foreign key guards Customer.branchId)', async () => {
    const created = await create(admin);
    const id = created.body['id'] as string;
    const customer = await h.call(h.accounting, 'POST', '/customers', {
      customerNo: `${h.tag}-${randomUUID().slice(0, 6)}`,
      type: 'INDIVIDUAL',
      fullName: `${h.tag} Tek Müşteri`,
      phone: uniqueTestPhone(),
      nationalId: uniqueTestTckn(),
      address: 'Test Mah. No:1, İstanbul',
      branchId: id,
    });
    expect(customer.status, JSON.stringify(customer.body)).toBe(201);
    madeCustomers.push(customer.body['id'] as string);

    const res = await h.call(admin, 'DELETE', `/admin/branches/${id}`, { reason: 'deneme' });
    expect(res.status).toBe(422);
    expect(res.body.error?.code).toBe('BRANCH_NOT_EMPTY');
    expect(await h.prisma.branch.findUnique({ where: { id } })).not.toBeNull();
  });

  it('a customer cannot be created in a branch that does not exist', async () => {
    const res = await h.call(h.accounting, 'POST', '/customers', {
      customerNo: `${h.tag}-${randomUUID().slice(0, 6)}`,
      type: 'INDIVIDUAL',
      fullName: `${h.tag} Hayalet`,
      phone: uniqueTestPhone(),
      nationalId: uniqueTestTckn(),
      address: 'Test Mah. No:1, İstanbul',
      branchId: randomUUID(),
    });
    expect(res.status).toBe(422);
    expect(res.body.error?.code).toBe('BRANCH_NOT_FOUND');
  });

  it('an unknown branch is 404', async () => {
    expect((await h.call(admin, 'DELETE', `/admin/branches/${randomUUID()}`, { reason: 'deneme' })).status).toBe(404);
    expect((await h.call(admin, 'PATCH', `/admin/branches/${randomUUID()}`, { name: 'Kimse', reason: 'deneme' })).status).toBe(404);
  });
});

describe('access and validation', () => {
  it('agent, branch manager and accounting are refused every branch route', async () => {
    for (const actor of [h.agent, h.manager, h.accounting]) {
      for (const [method, path, body] of [
        ['GET', '/admin/branches', undefined],
        ['POST', '/admin/branches', { code: code(), name: 'Olmaz Şubesi', reason: 'deneme' }],
        ['PATCH', `/admin/branches/${h.branch.id}`, { name: 'Olmaz', reason: 'deneme' }],
        ['DELETE', `/admin/branches/${h.branch.id}`, { reason: 'deneme' }],
      ] as const) {
        const res = await h.call(actor, method, path, body);
        expect(res.status, `${method} ${path}`).toBe(403);
        expect(res.body.error?.code).toBe('ROLE_NOT_ELIGIBLE');
      }
    }
  });

  it('rejects a bad code, a short name, a missing reason and an empty update', async () => {
    for (const body of [
      { code: 'A', name: 'Kısa Kod', reason: 'deneme' },
      { code: 'ŞUBE 1', name: 'Boşluklu', reason: 'deneme' },
      { code: code(), name: 'X', reason: 'deneme' },
      { code: code(), name: 'Gerekçesiz Şube' },
    ]) {
      expect((await h.call(admin, 'POST', '/admin/branches', body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await h.call(admin, 'PATCH', `/admin/branches/${h.branch.id}`, { reason: 'boş' })).status).toBe(400);
    expect((await h.call(admin, 'DELETE', `/admin/branches/${h.branch.id}`, {})).status).toBe(400);
  });
});
