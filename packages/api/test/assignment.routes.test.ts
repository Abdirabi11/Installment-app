import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { setupHarness, type Harness } from './support/moneyHarness.js';
import { uniqueTestPhone, uniqueTestTckn } from './support/identity.js';

// Customers and files may only be assigned to an active collection agent or
// branch manager of their own branch (assignee.util.ts). Before, any user id
// was stored as given — an agent could plant a file on the accounting user,
// the admin, or a colleague in another branch.
let h: Harness;
let colleague: string; // active agent, same branch
let inactiveColleague: string; // deactivated agent, same branch
let foreignAgent: string; // active agent, other branch
let foreignBranch: string;
let branchAccountant: string; // wrong role, right branch

const makeUser = async (name: string, role: 'COLLECTION_AGENT' | 'BRANCH_MANAGER', branchId: string, isActive = true): Promise<string> =>
  (
    await h.prisma.user.create({
      data: { email: `${h.tag.toLowerCase()}-${name}@example.com`, passwordHash: 'x', fullName: `${h.tag} ${name}`, role, branchId, isActive },
    })
  ).id;

beforeAll(async () => {
  h = await setupHarness('ASSIGN');
  foreignBranch = (await h.prisma.branch.create({ data: { code: `${h.tag}-FB`, name: `${h.tag} Foreign` } })).id;
  colleague = await makeUser('colleague', 'COLLECTION_AGENT', h.branch.id);
  inactiveColleague = await makeUser('gone', 'COLLECTION_AGENT', h.branch.id, false);
  foreignAgent = await makeUser('foreign', 'COLLECTION_AGENT', foreignBranch);
  // An ACCOUNTING user who happens to carry this branch id — right branch,
  // wrong role: still not someone a collection file can be assigned to.
  branchAccountant = (
    await h.prisma.user.create({
      data: { email: `${h.tag.toLowerCase()}-acct-in-branch@example.com`, passwordHash: 'x', fullName: `${h.tag} acct`, role: 'ACCOUNTING', branchId: h.branch.id },
    })
  ).id;
}, 60_000);

afterAll(async () => {
  await h.close();
}, 60_000);

const newFile = (actor: Harness['agent'], assignedUserId?: string) =>
  h.call(actor, 'POST', '/files', {
    customerId: h.customer.id,
    branchId: h.branch.id,
    ...(assignedUserId ? { assignedUserId } : {}),
    type: 'TEDAVI',
    currency: 'TRY',
    totalAmount: '100000',
  });

describe('file assignment', () => {
  it('an agent may assign a file to themselves (the default) or to an active colleague of the same branch', async () => {
    const own = await newFile(h.agent);
    expect(own.status, JSON.stringify(own.body)).toBe(201);
    expect(own.body['assignedUserId']).toBe(h.agent.id);
    const toColleague = await newFile(h.agent, colleague);
    expect(toColleague.status, JSON.stringify(toColleague.body)).toBe(201);
  });

  it('refuses the accounting user, another branch’s agent, and a deactivated colleague — for agents and managers alike', async () => {
    for (const actor of [h.agent, h.manager]) {
      for (const target of [h.accounting.id, foreignAgent, inactiveColleague, branchAccountant]) {
        const res = await newFile(actor, target);
        expect(res.status).toBe(422);
        expect(res.body.error?.code).toBe('ASSIGNEE_NOT_IN_BRANCH');
      }
    }
  });

  it('the GM may open a file in any branch, but its assignee must still belong to that branch', async () => {
    const mismatch = await newFile(h.gm, foreignAgent);
    expect(mismatch.body.error?.code).toBe('ASSIGNEE_NOT_IN_BRANCH');
    expect((await newFile(h.gm, colleague)).status).toBe(201);
  });

  it('accounting may not open a file at all (CREATE_FILE — §34, client 2026-11-02)', async () => {
    const res = await newFile(h.accounting, colleague);
    expect(res.status).toBe(403);
    expect(res.body.error?.code).toBe('ROLE_NOT_ELIGIBLE');
  });
});

describe('customer assignment', () => {
  const newCustomer = (assignedUserId: string, suffix: string) =>
    h.call(h.manager, 'POST', '/customers', {
      customerNo: `${h.tag}-${suffix}`,
      type: 'INDIVIDUAL',
      fullName: `${h.tag} ${suffix}`,
      phone: uniqueTestPhone(),
      nationalId: uniqueTestTckn(),
      address: 'Test Mah. No:1, İstanbul',
      branchId: h.branch.id,
      assignedUserId,
    });

  it('applies the same rule on create and on reassignment', async () => {
    expect((await newCustomer(foreignAgent, 'C-BAD')).body.error?.code).toBe('ASSIGNEE_NOT_IN_BRANCH');
    const ok = await newCustomer(colleague, 'C-OK');
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    const id = ok.body['id'] as string;
    const moved = await h.call(h.manager, 'PATCH', `/customers/${id}`, { assignedUserId: h.accounting.id });
    expect(moved.body.error?.code).toBe('ASSIGNEE_NOT_IN_BRANCH');
  });

  it('an unrelated edit does not fail on an assignment made before the rule existed', async () => {
    const ok = await newCustomer(colleague, 'C-LEGACY');
    const id = ok.body['id'] as string;
    await h.prisma.customer.update({ where: { id }, data: { assignedUserId: foreignAgent } }); // legacy data
    const res = await h.call(h.manager, 'PATCH', `/customers/${id}`, { phone: uniqueTestPhone() });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  });
});
