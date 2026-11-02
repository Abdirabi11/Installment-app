import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createActiveFile, day, setupHarness, today, type Actor, type Harness } from './support/moneyHarness.js';

// Priority 3 back end: the interaction log (POST/GET /interactions) and task
// ownership rules (POST/PATCH /tasks), through the real app.

let h: Harness;
let otherAgent: Actor; // same branch, customer not assigned to them
let foreignAgent: Actor; // another branch
let inactive: Actor;
let admin: Actor;
let foreignBranch: { id: string };

beforeAll(async () => {
  h = await setupHarness('CRM');
  const { signAccessToken } = await import('../src/security/jwt.js');
  foreignBranch = await h.prisma.branch.create({ data: { code: `${h.tag}-FB`, name: `${h.tag} Foreign` } });
  const make = async (role: 'COLLECTION_AGENT' | 'SYSTEM_ADMIN', name: string, branchId: string | null, isActive = true): Promise<Actor> => {
    const user = await h.prisma.user.create({
      data: { email: `${h.tag.toLowerCase()}-${name}@example.com`, passwordHash: 'x', fullName: `${h.tag} ${name}`, role, branchId, isActive },
    });
    const session = await h.prisma.session.create({
      data: { userId: user.id, refreshTokenHash: `${h.tag}-${name}-${randomUUID()}`, familyId: randomUUID(), expiresAt: new Date(Date.now() + 3_600_000) },
    });
    return { id: user.id, sessionId: session.id, token: await signAccessToken({ sub: user.id, role, branchId, sessionId: session.id }) };
  };
  otherAgent = await make('COLLECTION_AGENT', 'other', h.branch.id);
  foreignAgent = await make('COLLECTION_AGENT', 'foreign', foreignBranch.id);
  inactive = await make('COLLECTION_AGENT', 'inactive', h.branch.id, false);
  admin = await make('SYSTEM_ADMIN', 'admin', null);
}, 60_000);

beforeEach(async () => {
  await h.resetRateLimits();
  await h.freshCustomer();
});

afterAll(async () => {
  const ids = [otherAgent, foreignAgent, inactive, admin].map((a) => a.id);
  const customerIds = (await h.prisma.customer.findMany({ where: { branchId: h.branch.id }, select: { id: true } })).map((c) => c.id);
  await h.prisma.interaction.deleteMany({ where: { customerId: { in: customerIds } } });
  await h.prisma.collectionTask.deleteMany({ where: { customerId: { in: customerIds } } });
  await h.prisma.idempotencyRecord.deleteMany({ where: { userId: { in: ids } } });
  await h.prisma.session.deleteMany({ where: { userId: { in: ids } } });
  await h.prisma.user.deleteMany({ where: { id: { in: ids } } });
  await h.prisma.branch.delete({ where: { id: foreignBranch.id } });
  await h.close();
}, 60_000);

const oneFile = () => createActiveFile(h, '50000', { planType: 'EQUAL', count: 1, intervalType: 'MONTHLY', firstDueDate: day(-3) });

describe('interactions', () => {
  it('an agent logs a call on a file of their customer: 201, author is the caller (not the body), listed newest first', async () => {
    const file = await oneFile();
    const earlier = new Date(Date.now() - 2 * 3_600_000);
    const first = await h.call(h.agent, 'POST', '/interactions', {
      customerId: h.customer.id, fileId: file.fileId, channel: 'PHONE', outcome: 'UNREACHABLE', occurredAt: earlier.toISOString(),
    });
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const second = await h.call(h.agent, 'POST', '/interactions', {
      customerId: h.customer.id, channel: 'IN_PERSON', outcome: 'PROMISE_GIVEN', note: 'Cuma günü 500 TL getirecek', userId: otherAgent.id,
    });
    expect(second.status).toBe(201);
    expect(second.body).toMatchObject({ userId: h.agent.id, channel: 'IN_PERSON', outcome: 'PROMISE_GIVEN', fileId: null });
    expect(second.body['userName']).toContain('agent');

    const list = await h.call(h.agent, 'GET', `/interactions?customerId=${h.customer.id}`);
    expect(list.status).toBe(200);
    const items = list.body['items'] as Array<{ id: string }>;
    expect(items.map((i) => i.id)).toEqual([second.body['id'], first.body['id']]);
    expect(list.body['total']).toBe(2);

    const byFile = await h.call(h.agent, 'GET', `/interactions?customerId=${h.customer.id}&fileId=${file.fileId}`);
    expect((byFile.body['items'] as unknown[]).length).toBe(1);
  });

  it('scope: another agent (same branch), another branch, and SYSTEM_ADMIN cannot log or list', async () => {
    const body = { customerId: h.customer.id, channel: 'SMS', outcome: 'WILL_PAY' };
    expect((await h.call(otherAgent, 'POST', '/interactions', body)).status).toBe(404);
    expect((await h.call(foreignAgent, 'POST', '/interactions', body)).status).toBe(404);
    expect((await h.call(admin, 'POST', '/interactions', body)).status).toBe(403);
    // The manager (branch) and the GM (all) can; Muhasebe only reads (§34).
    expect((await h.call(h.manager, 'POST', '/interactions', body)).status).toBe(201);
    expect((await h.call(h.gm, 'POST', '/interactions', body)).status).toBe(201);
    expect((await h.call(h.accounting, 'POST', '/interactions', body)).status).toBe(403);
    expect(((await h.call(h.accounting, 'GET', `/interactions?customerId=${h.customer.id}`)).body['items'] as unknown[]).length).toBe(2);
    expect(((await h.call(h.agent, 'GET', `/interactions?customerId=${h.customer.id}`)).body['items'] as unknown[]).length).toBe(2);
    // Two entries exist; out of scope, they are simply not there.
    expect(((await h.call(otherAgent, 'GET', `/interactions?customerId=${h.customer.id}`)).body['items'] as unknown[]).length).toBe(0);
    expect(((await h.call(foreignAgent, 'GET', `/interactions?customerId=${h.customer.id}`)).body['items'] as unknown[]).length).toBe(0);
    expect((await h.call(admin, 'GET', `/interactions?customerId=${h.customer.id}`)).status).toBe(403);
  });

  it('refuses: another customer’s file, a task of another customer, a future date, unknown outcome, missing key; a retried key replays', async () => {
    const file = await oneFile();
    const mine = h.customer.id;
    await h.freshCustomer();
    const other = h.customer.id;
    const otherFile = await oneFile();

    expect((await h.call(h.agent, 'POST', '/interactions', { customerId: mine, fileId: otherFile.fileId, channel: 'PHONE', outcome: 'OTHER' })).status).toBe(404);
    const task = await h.call(h.agent, 'POST', '/tasks', { customerId: other, fileId: otherFile.fileId, type: 'OVERDUE_CALL', dueDate: today(), ownerId: h.agent.id });
    expect(task.status, JSON.stringify(task.body)).toBe(201);
    expect((await h.call(h.agent, 'POST', '/interactions', { customerId: mine, taskId: task.body['id'], channel: 'PHONE', outcome: 'OTHER' })).status).toBe(404);
    const future = await h.call(h.agent, 'POST', '/interactions', {
      customerId: mine, fileId: file.fileId, channel: 'PHONE', outcome: 'OTHER', occurredAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    expect(future.status).toBe(422);
    expect(future.body.error?.code).toBe('INTERACTION_IN_FUTURE');
    expect((await h.call(h.agent, 'POST', '/interactions', { customerId: mine, channel: 'PHONE', outcome: 'ANGRY' })).status).toBe(400);
    expect((await h.call(h.agent, 'POST', '/interactions', { customerId: mine, channel: 'PHONE', outcome: 'OTHER' }, null)).status).toBe(422);

    const key = `${h.tag}-${randomUUID()}`;
    const a = await h.call(h.agent, 'POST', '/interactions', { customerId: mine, channel: 'PHONE', outcome: 'WILL_PAY' }, key);
    const b = await h.call(h.agent, 'POST', '/interactions', { customerId: mine, channel: 'PHONE', outcome: 'WILL_PAY' }, key);
    expect(a.status).toBe(201);
    expect(b.body['id']).toBe(a.body['id']);
    expect(await h.prisma.interaction.count({ where: { customerId: mine, outcome: 'WILL_PAY' } })).toBe(1);
  });
});

describe('task owners', () => {
  it('the owner must be an active staff member who can see the file — on create and on reassignment', async () => {
    const file = await oneFile();
    const base = { customerId: h.customer.id, fileId: file.fileId, type: 'OVERDUE_CALL', dueDate: today() };
    const refused = async (ownerId: string) => {
      const res = await h.call(h.agent, 'POST', '/tasks', { ...base, ownerId });
      expect(res.status, ownerId).toBe(422);
      expect(res.body.error?.code).toBe('TASK_OWNER_INVALID');
    };
    await refused(randomUUID()); // nobody
    await refused(inactive.id); // deactivated
    await refused(admin.id); // SYSTEM_ADMIN
    await refused(foreignAgent.id); // another branch
    await refused(otherAgent.id); // same branch, but the file is not theirs

    const ok = await h.call(h.agent, 'POST', '/tasks', { ...base, ownerId: h.agent.id });
    expect(ok.status).toBe(201);
    expect((await h.call(h.agent, 'POST', '/tasks', { ...base, ownerId: h.manager.id })).status).toBe(201); // branch manager sees the branch

    const reassign = await h.call(h.manager, 'PATCH', `/tasks/${ok.body['id'] as string}`, { ownerId: foreignAgent.id });
    expect(reassign.status).toBe(422);
    expect(reassign.body.error?.code).toBe('TASK_OWNER_INVALID');
    const toAccounting = await h.call(h.manager, 'PATCH', `/tasks/${ok.body['id'] as string}`, { ownerId: h.accounting.id, status: 'IN_PROGRESS' });
    expect(toAccounting.status, JSON.stringify(toAccounting.body)).toBe(200);
    expect(toAccounting.body).toMatchObject({ ownerId: h.accounting.id, status: 'IN_PROGRESS' });
  });
});
