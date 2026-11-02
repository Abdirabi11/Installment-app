import { randomUUID } from 'node:crypto';

import {
  createCustomerSchema,
  createFileSchema,
  createInteractionSchema,
  createPlanSchema,
  createPromiseSchema,
  createTaskSchema,
  grantCustomerBranchAccessSchema,
} from '@alacak-takip/shared';
import { Role } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { uniqueTestPhone, uniqueTestTckn } from './support/identity.js';
import { createActiveFile, createDraftFile, day, post, setupHarness, type Actor, type Harness } from './support/moneyHarness.js';

// ══════════ Muhasebe (ACCOUNTING) authority — exactly §34 + client decisions ══════════
// §34 gives Muhasebe: Tahsilat kontrolü, Kasa / banka işlemleri, Ekstre,
// Finansal raporlar. Client 2026-10-29: the financial changes (each behind
// its §35 grant). Client 2026-11-01: change requests by grant. Removed on
// 2026-11-02 (neither spec nor client): creating customers, files and first
// plans, interactions / promises / tasks, the forensic report, customer
// branch access, and moving a customer's home branch or Sorumlu Personel.
// Each removal is checked at the route AND in the service (defence in depth);
// the GENERAL_MANAGER keeps all of them; branch staff are unchanged.

let h: Harness;
let agentB: Actor;
let otherBranchId: string;
let svc: {
  customer: typeof import('../src/services/customer.service.js');
  file: typeof import('../src/services/file.service.js');
  plan: typeof import('../src/services/plan.service.js');
  interaction: typeof import('../src/services/interaction.service.js');
  promise: typeof import('../src/services/promise.service.js');
  task: typeof import('../src/services/task.service.js');
  access: typeof import('../src/services/customerBranchAccess.service.js');
};

const META = { ip: '127.0.0.1', userAgent: 'accounting-authority.test' };
const PLAN = { planType: 'EQUAL' as const, count: 3, intervalType: 'MONTHLY' as const, firstDueDate: day(10) };
const ROLE_DENIED = { name: 'ForbiddenError', code: 'ROLE_NOT_ELIGIBLE' };

const accountingAuth = () => ({ userId: h.accounting.id, role: Role.ACCOUNTING, branchId: null, sessionId: h.accounting.sessionId });

let seq = 0;
const customerBody = (branchId: string) => ({
  customerNo: `${h.tag}-K${++seq}`,
  type: 'INDIVIDUAL',
  fullName: `${h.tag} Hasta ${seq}`,
  phone: uniqueTestPhone(),
  nationalId: uniqueTestTckn(),
  address: 'Atatürk Cad. No:1 Kadıköy / İstanbul',
  branchId,
});

const expectRoleDenied = (res: { status: number; body: { error?: { code: string } } }, label: string): void => {
  expect(res.status, `${label}: ${JSON.stringify(res.body)}`).toBe(403);
  expect(res.body.error?.code, label).toBe('ROLE_NOT_ELIGIBLE');
};

const newPromise = async (fileId: string, actor: Actor = h.agent) => {
  const res = await h.call(actor, 'POST', '/promises', {
    customerId: h.customer.id,
    fileId,
    interviewAt: day(0),
    promisedAt: day(5),
    amount: '100',
    currency: 'TRY',
    channel: 'PHONE',
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as { id: string; updatedAt: string };
};

const newTask = async (fileId: string, ownerId: string, actor: Actor = h.agent) => {
  const res = await h.call(actor, 'POST', '/tasks', { customerId: h.customer.id, fileId, type: 'OVERDUE_CALL', dueDate: day(1), ownerId });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body['id'] as string;
};

beforeAll(async () => {
  h = await setupHarness('ACCT');
  agentB = await h.makeUser('COLLECTION_AGENT', 'agent-b', [], 'other');
  otherBranchId = (await h.otherBranch()).id;
  svc = {
    customer: await import('../src/services/customer.service.js'),
    file: await import('../src/services/file.service.js'),
    plan: await import('../src/services/plan.service.js'),
    interaction: await import('../src/services/interaction.service.js'),
    promise: await import('../src/services/promise.service.js'),
    task: await import('../src/services/task.service.js'),
    access: await import('../src/services/customerBranchAccess.service.js'),
  };
});

afterAll(async () => {
  // The harness cleans the money side; the CRM rows are this suite's.
  const customerIds = (await h.prisma.customer.findMany({ where: { branchId: { in: [h.branch.id, otherBranchId] } }, select: { id: true } })).map((c) => c.id);
  await h.prisma.interaction.deleteMany({ where: { customerId: { in: customerIds } } });
  await h.prisma.collectionTask.deleteMany({ where: { customerId: { in: customerIds } } });
  await h.prisma.paymentPromise.deleteMany({ where: { customerId: { in: customerIds } } });
  await h.close();
}, 60_000);

describe('16 — creating customers (CREATE_CUSTOMER)', () => {
  it('ACCOUNTING: 403 at the route and in the service; nothing written', async () => {
    const before = await h.prisma.customer.count();
    expectRoleDenied(await h.call(h.accounting, 'POST', '/customers', customerBody(h.branch.id)), 'route');
    await expect(svc.customer.createCustomer(accountingAuth(), createCustomerSchema.parse(customerBody(h.branch.id)), undefined, META)).rejects.toMatchObject(ROLE_DENIED);
    expect(await h.prisma.customer.count()).toBe(before);
  });

  it('GENERAL_MANAGER, BRANCH_MANAGER and COLLECTION_AGENT still create customers', async () => {
    for (const actor of [h.gm, h.manager, h.agent]) {
      const res = await h.call(actor, 'POST', '/customers', customerBody(h.branch.id));
      expect(res.status, JSON.stringify(res.body)).toBe(201);
    }
  });
});

describe('17 — new file, first plan, draft plan edits (CREATE_FILE, MANAGE_PLAN)', () => {
  it('ACCOUNTING: POST /files is 403 at the route and in the service', async () => {
    const body = { customerId: h.customer.id, branchId: h.branch.id, type: 'TEDAVI', currency: 'TRY', totalAmount: '90000' };
    expectRoleDenied(await h.call(h.accounting, 'POST', '/files', body), 'route');
    await expect(svc.file.createFile(accountingAuth(), createFileSchema.parse(body), undefined, META, new Date())).rejects.toMatchObject(ROLE_DENIED);
  });

  it('ACCOUNTING: a DRAFT file’s first plan — create and activate — is 403 (route reaches the service, which decides MANAGE_PLAN)', async () => {
    const fileId = await createDraftFile(h, '90000');
    expectRoleDenied(await h.call(h.accounting, 'POST', `/files/${fileId}/plans`, PLAN), 'create plan');
    await expect(svc.plan.createPlan(accountingAuth(), fileId, createPlanSchema.parse(PLAN), undefined, META)).rejects.toMatchObject(ROLE_DENIED);

    const draftPlanId = (await h.call(h.agent, 'POST', `/files/${fileId}/plans`, PLAN)).body['id'] as string;
    expectRoleDenied(await h.call(h.accounting, 'POST', `/files/${fileId}/plans/${draftPlanId}/activate`, {}), 'activate');
    await expect(svc.plan.activatePlan(accountingAuth(), fileId, draftPlanId, {}, undefined, META, new Date())).rejects.toMatchObject(ROLE_DENIED);
    expect((await h.prisma.installmentPlan.findUniqueOrThrow({ where: { id: draftPlanId } })).status).toBe('DRAFT');
    expect(await h.prisma.installmentPlan.count({ where: { fileId } })).toBe(1);
  });

  it('ACCOUNTING still passes the role check on a file that already had a plan (REPLACE_PLAN), meeting the domain rule', async () => {
    const file = await createActiveFile(h, '90000', PLAN);
    const res = await h.call(h.accounting, 'POST', `/files/${file.fileId}/plans`, PLAN);
    expect(res.status).toBe(422);
    expect(res.body.error?.code).toBe('FILE_NOT_DRAFT');
  });

  it('GENERAL_MANAGER opens a file and activates its first plan', async () => {
    const created = await h.call(h.gm, 'POST', '/files', { customerId: h.customer.id, branchId: h.branch.id, type: 'TEDAVI', currency: 'TRY', totalAmount: '90000' });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const fileId = created.body['id'] as string;
    const plan = await h.call(h.gm, 'POST', `/files/${fileId}/plans`, PLAN);
    expect(plan.status, JSON.stringify(plan.body)).toBe(201);
    const activated = await h.call(h.gm, 'POST', `/files/${fileId}/plans/${plan.body['id'] as string}/activate`, {});
    expect(activated.status, JSON.stringify(activated.body)).toBe(200);
  });
});

describe('18 — interactions, promises, tasks (ADD_INTERACTION)', () => {
  let fileId: string;
  beforeAll(async () => {
    fileId = (await createActiveFile(h, '90000', PLAN)).fileId;
  });

  it('ACCOUNTING: logging an interaction (and the AI draft) is 403 at the route and in the service', async () => {
    const body = { customerId: h.customer.id, fileId, channel: 'PHONE', outcome: 'WILL_PAY' };
    expectRoleDenied(await h.call(h.accounting, 'POST', '/interactions', body), 'interaction');
    expectRoleDenied(await h.call(h.accounting, 'GET', '/interactions/draft/availability'), 'draft availability');
    await expect(svc.interaction.createInteraction(accountingAuth(), createInteractionSchema.parse(body), new Date(), META)).rejects.toMatchObject(ROLE_DENIED);
    expect(await h.prisma.interaction.count({ where: { userId: h.accounting.id } })).toBe(0);
  });

  it('ACCOUNTING: taking, editing and cancelling a promise are 403 at the route and in the service', async () => {
    const body = { customerId: h.customer.id, fileId, interviewAt: day(0), promisedAt: day(5), amount: '100', currency: 'TRY', channel: 'PHONE' };
    expectRoleDenied(await h.call(h.accounting, 'POST', '/promises', body), 'create');
    await expect(svc.promise.createPromise(accountingAuth(), createPromiseSchema.parse(body), undefined, META)).rejects.toMatchObject(ROLE_DENIED);

    const p = await newPromise(fileId);
    expectRoleDenied(await h.call(h.accounting, 'PATCH', `/promises/${p.id}`, { updatedAt: p.updatedAt, amount: '50', editReason: 'Tutar düzeltildi' }), 'edit');
    expectRoleDenied(await h.call(h.accounting, 'PATCH', `/promises/${p.id}`, { status: 'CANCELLED', note: 'Müşteri vazgeçti' }), 'cancel');
    await expect(svc.promise.cancelPromise(accountingAuth(), p.id, { status: 'CANCELLED', note: 'x' }, undefined, META, new Date())).rejects.toMatchObject(ROLE_DENIED);
    expect((await h.prisma.paymentPromise.findUniqueOrThrow({ where: { id: p.id } })).status).toBe('PENDING');
  });

  it('ACCOUNTING: creating a task, cancelling or reassigning one, or working someone else’s, is 403', async () => {
    const body = { customerId: h.customer.id, fileId, type: 'OVERDUE_CALL', dueDate: day(1), ownerId: h.accounting.id };
    expectRoleDenied(await h.call(h.accounting, 'POST', '/tasks', body), 'create');
    await expect(svc.task.createTask(accountingAuth(), createTaskSchema.parse(body), META)).rejects.toMatchObject(ROLE_DENIED);

    const own = await newTask(fileId, h.accounting.id);
    expectRoleDenied(await h.call(h.accounting, 'PATCH', `/tasks/${own}`, { status: 'CANCELLED' }), 'cancel own');
    expectRoleDenied(await h.call(h.accounting, 'PATCH', `/tasks/${own}`, { priority: 'URGENT' }), 'reprioritise own');
    expectRoleDenied(await h.call(h.accounting, 'PATCH', `/tasks/${own}`, { status: 'DONE', ownerId: h.agent.id }), 'done + reassign');
    await expect(svc.task.updateTask(accountingAuth(), own, { status: 'CANCELLED' }, new Date(), META)).rejects.toMatchObject(ROLE_DENIED);

    const agents = await newTask(fileId, h.agent.id);
    expectRoleDenied(await h.call(h.accounting, 'PATCH', `/tasks/${agents}`, { status: 'IN_PROGRESS' }), 'someone else’s');
    expect((await h.prisma.collectionTask.findUniqueOrThrow({ where: { id: own } })).status).toBe('OPEN');
    expect((await h.prisma.collectionTask.findUniqueOrThrow({ where: { id: agents } })).status).toBe('OPEN');
  });

  it('ACCOUNTING can still START and COMPLETE a task assigned to it (route and service)', async () => {
    const viaRoute = await newTask(fileId, h.accounting.id);
    const started = await h.call(h.accounting, 'PATCH', `/tasks/${viaRoute}`, { status: 'IN_PROGRESS' });
    expect(started.status, JSON.stringify(started.body)).toBe(200);
    expect(started.body['status']).toBe('IN_PROGRESS');
    const done = await h.call(h.accounting, 'PATCH', `/tasks/${viaRoute}`, { status: 'DONE' });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body['status']).toBe('DONE');

    const viaService = await newTask(fileId, h.accounting.id);
    const r = await svc.task.updateTask(accountingAuth(), viaService, { status: 'DONE' }, new Date(), META);
    expect(r.status).toBe('DONE');
  });

  it('ACCOUNTING still READS interactions, promises and tasks', async () => {
    const logged = await h.call(h.agent, 'POST', '/interactions', { customerId: h.customer.id, fileId, channel: 'SMS', outcome: 'WILL_PAY' });
    expect(logged.status, JSON.stringify(logged.body)).toBe(201);
    await newPromise(fileId);
    await newTask(fileId, h.agent.id);
    for (const path of [`/interactions?customerId=${h.customer.id}`, `/promises?customerId=${h.customer.id}`, `/tasks?fileId=${fileId}`]) {
      const res = await h.call(h.accounting, 'GET', path);
      expect(res.status, path).toBe(200);
      expect((res.body['items'] as unknown[]).length, path).toBeGreaterThan(0);
    }
  });

  it('GENERAL_MANAGER and branch staff keep all of it', async () => {
    for (const actor of [h.gm, h.manager, h.agent]) {
      expect((await h.call(actor, 'POST', '/interactions', { customerId: h.customer.id, fileId, channel: 'PHONE', outcome: 'WILL_PAY' })).status).toBe(201);
      const p = await newPromise(fileId, actor);
      const edited = await h.call(actor, 'PATCH', `/promises/${p.id}`, { updatedAt: p.updatedAt, amount: '90', editReason: 'Tutar düzeltildi' });
      expect(edited.status, JSON.stringify(edited.body)).toBe(200);
      expect((await h.call(actor, 'PATCH', `/promises/${p.id}`, { status: 'CANCELLED', note: 'Müşteri vazgeçti' })).status).toBe(200);
      const task = await newTask(fileId, h.agent.id, actor);
      expect((await h.call(actor, 'PATCH', `/tasks/${task}`, { status: 'CANCELLED' })).status).toBe(200);
    }
  });
});

describe('20 — customer branch access (MANAGE_CUSTOMER_BRANCH_ACCESS), service layer', () => {
  it('ACCOUNTING: grant and revoke are refused in the service too (the route is covered in customer-identity.routes.test)', async () => {
    const input = grantCustomerBranchAccessSchema.parse({ branchId: otherBranchId, assignedUserId: agentB.id, reason: 'Hasta diğer şubede devam ediyor' });
    await expect(svc.access.grantCustomerBranchAccess(accountingAuth(), h.customer.id, input, undefined, META)).rejects.toMatchObject(ROLE_DENIED);
    await expect(svc.access.revokeCustomerBranchAccess(accountingAuth(), h.customer.id, randomUUID(), { reason: 'x'.repeat(5) }, undefined, META)).rejects.toMatchObject(
      ROLE_DENIED,
    );
    expect(await h.prisma.customerBranchAccess.count({ where: { customerId: h.customer.id } })).toBe(0);
  });
});

describe('21 — home branch / Sorumlu Personel (REASSIGN_CUSTOMER)', () => {
  let customerId: string;
  beforeAll(async () => {
    const res = await h.call(h.agent, 'POST', '/customers', customerBody(h.branch.id));
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    customerId = res.body['id'] as string;
  });

  it('ACCOUNTING: moving the branch or changing the assignee is 403 (route and service); nothing changes', async () => {
    expectRoleDenied(await h.call(h.accounting, 'PATCH', `/customers/${customerId}`, { branchId: otherBranchId, assignedUserId: agentB.id }), 'branch move');
    expectRoleDenied(await h.call(h.accounting, 'PATCH', `/customers/${customerId}`, { assignedUserId: h.manager.id }), 'assignee');
    await expect(svc.customer.updateCustomer(accountingAuth(), customerId, { assignedUserId: h.manager.id }, undefined, META)).rejects.toMatchObject(ROLE_DENIED);
    const row = await h.prisma.customer.findUniqueOrThrow({ where: { id: customerId } });
    expect(row.branchId).toBe(h.branch.id);
    expect(row.assignedUserId).toBe(h.agent.id);
  });

  it('ACCOUNTING may still correct contact details (branch and assignee posted back unchanged) and identity fields', async () => {
    const contact = await h.call(h.accounting, 'PATCH', `/customers/${customerId}`, {
      branchId: h.branch.id,
      assignedUserId: h.agent.id,
      address: 'Yeni Adres Mah. No:5 Kadıköy / İstanbul',
    });
    expect(contact.status, JSON.stringify(contact.body)).toBe(200);
    const identity = await h.call(h.accounting, 'PATCH', `/customers/${customerId}`, { fullName: `${h.tag} Düzeltilmiş Ad` });
    expect(identity.status, JSON.stringify(identity.body)).toBe(200);
    expect(identity.body['fullName']).toBe(`${h.tag} Düzeltilmiş Ad`);
  });

  it('GENERAL_MANAGER moves the customer; the branch manager reassigns within the branch', async () => {
    const reassign = await h.call(h.manager, 'PATCH', `/customers/${customerId}`, { assignedUserId: h.manager.id });
    expect(reassign.status, JSON.stringify(reassign.body)).toBe(200);
    const move = await h.call(h.gm, 'PATCH', `/customers/${customerId}`, { branchId: otherBranchId, assignedUserId: agentB.id });
    expect(move.status, JSON.stringify(move.body)).toBe(200);
    expect(move.body['branchId']).toBe(otherBranchId);
  });
});

describe('1–14 — what Muhasebe keeps', () => {
  it('views files, plans, collections, customers; the statement and its PDF / Excel export; dashboard and reports', async () => {
    const file = await createActiveFile(h, '90000', PLAN);
    for (const path of [
      `/files/${file.fileId}`,
      `/files/${file.fileId}/plans/active`,
      `/files/${file.fileId}/plans`,
      `/collections?fileId=${file.fileId}`,
      `/customers/${h.customer.id}`,
      `/customers/${h.customer.id}/branch-access`,
      `/statements?customerId=${h.customer.id}&fileId=${file.fileId}`,
      '/dashboard',
      `/reports/financial-summary?dateFrom=${new Date().toISOString().slice(0, 8)}01&dateTo=${new Date().toISOString().slice(0, 10)}`,
      '/reports/aging',
      '/change-requests',
    ]) {
      const res = await h.call(h.accounting, 'GET', path);
      expect(res.status, `${path}: ${JSON.stringify(res.body).slice(0, 300)}`).toBe(200);
    }
    for (const format of ['PDF', 'EXCEL']) {
      const res = await fetch(`${h.baseUrl}/statements/export?customerId=${h.customer.id}&fileId=${file.fileId}&format=${format}`, {
        headers: { authorization: `Bearer ${h.accounting.token}` },
      });
      expect(res.status, format).toBe(200);
    }
  });

  it('posts a collection (Kasa / banka) and cancels it with its COLLECTION_CANCEL grant', async () => {
    const file = await createActiveFile(h, '90000', PLAN);
    const posted = await post(h, h.accounting, file.fileId, { amount: '30000' });
    expect(posted.status, JSON.stringify(posted.body)).toBe(201);
    const cancelled = await h.call(h.accounting, 'POST', `/collections/${posted.body['id'] as string}/cancel`, { reason: 'Yanlış dosyaya girilmiş tahsilat' });
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
  });

  it('cancels a DRAFT file (CANCEL_FILE) and previews a vade change with its DUE_DATE_CHANGE grant', async () => {
    const draft = await createDraftFile(h, '90000');
    const cancelled = await h.call(h.accounting, 'POST', `/files/${draft}/cancel`, { reason: 'Yanlış müşteriye açılmış dosya' });
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);

    const acct = await h.makeUser('ACCOUNTING', 'acct-dd', ['DUE_DATE_CHANGE']);
    const file = await createActiveFile(h, '90000', PLAN);
    const first = file.installments[0];
    const preview = await h.call(acct, 'POST', `/files/${file.fileId}/change-requests/preview`, {
      kind: 'DUE_DATE_CHANGE',
      basePlanId: file.planId,
      payload: { changes: [{ installmentId: first?.id, newDueDate: day(40) }] },
      reason: 'Hasta maaş gününe göre erteleme istedi',
    });
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
  });
});
