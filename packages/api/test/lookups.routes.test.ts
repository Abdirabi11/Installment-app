import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { setupHarness, type Actor, type Harness } from './support/moneyHarness.js';

// GET /lookups/branches and /lookups/staff — the names behind the dashboard
// and report filters, scoped like the filters themselves are honoured.
let h: Harness;
let foreignBranch: { id: string };
let foreignAgent: Actor;
let formerAgent: Actor; // deactivated, same branch
let admin: Actor;

beforeAll(async () => {
  h = await setupHarness('LOOKUP');
  const { signAccessToken } = await import('../src/security/jwt.js');
  foreignBranch = await h.prisma.branch.create({ data: { code: `${h.tag}-FB`, name: `${h.tag} Foreign` } });
  const make = async (role: 'COLLECTION_AGENT' | 'SYSTEM_ADMIN', name: string, branchId: string | null, isActive = true): Promise<Actor> => {
    const user = await h.prisma.user.create({
      data: { email: `${h.tag.toLowerCase()}-${name}@example.com`, passwordHash: 'x', fullName: `${h.tag} ${name}`, role, branchId, isActive },
    });
    const session = await h.prisma.session.create({
      data: { userId: user.id, refreshTokenHash: `${h.tag}-${name}-${randomUUID()}`, familyId: randomUUID(), expiresAt: new Date(Date.now() + 3_600_000), mfaAt: new Date() },
    });
    return { id: user.id, sessionId: session.id, token: await signAccessToken({ sub: user.id, role, branchId, sessionId: session.id, mfa: true }) };
  };
  foreignAgent = await make('COLLECTION_AGENT', 'foreign', foreignBranch.id);
  formerAgent = await make('COLLECTION_AGENT', 'former', h.branch.id, false);
  admin = await make('SYSTEM_ADMIN', 'admin', null);
}, 60_000);

afterAll(async () => {
  const ids = [foreignAgent, formerAgent, admin].map((a) => a.id);
  await h.prisma.session.deleteMany({ where: { userId: { in: ids } } });
  await h.prisma.user.deleteMany({ where: { id: { in: ids } } });
  await h.prisma.branch.delete({ where: { id: foreignBranch.id } });
  await h.close();
}, 60_000);

type Item = Record<string, unknown> & { id: string };
const items = async (actor: Actor, path: string): Promise<Item[]> => {
  const res = await h.call(actor, 'GET', path);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body['items'] as Item[];
};
const ids = (xs: Item[]) => xs.map((x) => x.id);

describe('GET /lookups/branches', () => {
  it('accounting sees every branch; a manager and an agent only their own; SYSTEM_ADMIN is refused', async () => {
    const all = ids(await items(h.accounting, '/lookups/branches'));
    expect(all).toEqual(expect.arrayContaining([h.branch.id, foreignBranch.id]));
    expect(ids(await items(h.manager, '/lookups/branches'))).toEqual([h.branch.id]);
    expect(ids(await items(h.agent, '/lookups/branches'))).toEqual([h.branch.id]);
    expect((await h.call(admin, 'GET', '/lookups/branches')).status).toBe(403);
  });
});

describe('GET /lookups/staff', () => {
  it('accounting: collectors of every branch (incl. deactivated, flagged); never accounting/admin; names only', async () => {
    const staff = await items(h.accounting, '/lookups/staff');
    expect(ids(staff)).toEqual(expect.arrayContaining([h.agent.id, h.manager.id, foreignAgent.id, formerAgent.id]));
    expect(ids(staff)).not.toContain(h.accounting.id);
    expect(ids(staff)).not.toContain(admin.id);
    expect(staff.find((s) => s.id === formerAgent.id)).toMatchObject({ isActive: false });
    for (const s of staff) expect(Object.keys(s).sort()).toEqual(['branchId', 'fullName', 'id', 'isActive', 'role']);
  });

  it('a branch manager sees only their branch’s staff; an agent only themselves; SYSTEM_ADMIN is refused', async () => {
    const mine = ids(await items(h.manager, '/lookups/staff'));
    expect(mine).toEqual(expect.arrayContaining([h.agent.id, h.manager.id, formerAgent.id]));
    expect(mine).not.toContain(foreignAgent.id);
    expect(ids(await items(h.agent, '/lookups/staff'))).toEqual([h.agent.id]);
    expect((await h.call(admin, 'GET', '/lookups/staff')).status).toBe(403);
  });
});
