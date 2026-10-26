import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { ExtractionContext, ExtractionResult, InteractionExtractor } from '../src/ai/interactionExtractor.js';
import { createActiveFile, day, setupHarness, type Actor, type Harness } from './support/moneyHarness.js';

// Görüşme Asistanı: POST /interactions/draft through the real app, with the
// model call replaced by a stub — no suite ever reaches a real provider.

let h: Harness;
let foreignAgent: Actor;
let admin: Actor;
let foreignBranch: { id: string };
let setExtractor: (next: InteractionExtractor | null) => void;
let istanbulToday: () => { year: number; month: number; day: number };

type Call = { note: string; context: ExtractionContext };
let calls: Call[];

const isoDay = (d: { year: number; month: number; day: number }): string =>
  `${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`;
const addDays = (d: { year: number; month: number; day: number }, n: number) => {
  const t = new Date(Date.UTC(d.year, d.month - 1, d.day + n));
  return { year: t.getUTCFullYear(), month: t.getUTCMonth() + 1, day: t.getUTCDate() };
};

const stub = (draft: Partial<ExtractionResult['draft']> = {}): InteractionExtractor => async (note, context) => {
  calls.push({ note, context });
  const today = istanbulToday();
  return {
    draft: {
      outcome: 'PROMISE_GIVEN',
      channel: 'PHONE',
      summary: 'Ayın 15inde ödeyeceğini söyledi.',
      promise: { date: isoDay(addDays(today, 5)), amount: '2500.50' },
      suggestedTask: { type: 'PROMISE_FOLLOWUP', dueDate: isoDay(addDays(today, 6)), priority: 'NORMAL' },
      ...draft,
    },
    meta: { model: 'stub-model', promptVersion: 'test/v0', inputTokens: 10, outputTokens: 5, latencyMs: 1 },
  };
};

beforeAll(async () => {
  h = await setupHarness('AIDRAFT');
  ({ setInteractionExtractorForTests: setExtractor } = await import('../src/handlers/interaction.handlers.js'));
  const { istanbulDate } = await import('../src/services/localDate.util.js');
  istanbulToday = () => istanbulDate(new Date());
  const { signAccessToken } = await import('../src/security/jwt.js');
  foreignBranch = await h.prisma.branch.create({ data: { code: `${h.tag}-FB`, name: `${h.tag} Foreign` } });
  const make = async (role: 'COLLECTION_AGENT' | 'SYSTEM_ADMIN', name: string, branchId: string | null): Promise<Actor> => {
    const user = await h.prisma.user.create({
      data: { email: `${h.tag.toLowerCase()}-${name}@example.com`, passwordHash: 'x', fullName: `${h.tag} ${name}`, role, branchId },
    });
    const session = await h.prisma.session.create({
      data: { userId: user.id, refreshTokenHash: `${h.tag}-${name}-${randomUUID()}`, familyId: randomUUID(), expiresAt: new Date(Date.now() + 3_600_000), mfaAt: new Date(), stepUpAt: new Date() },
    });
    return { id: user.id, sessionId: session.id, token: await signAccessToken({ sub: user.id, role, branchId, sessionId: session.id, mfa: true }) };
  };
  foreignAgent = await make('COLLECTION_AGENT', 'foreign', foreignBranch.id);
  admin = await make('SYSTEM_ADMIN', 'admin', null);
}, 60_000);

beforeEach(async () => {
  calls = [];
  setExtractor(stub());
  await h.resetRateLimits();
  await h.freshCustomer();
});

afterAll(async () => {
  setExtractor(null);
  const ids = [foreignAgent, admin].map((a) => a.id);
  await h.prisma.session.deleteMany({ where: { userId: { in: ids } } });
  await h.prisma.user.deleteMany({ where: { id: { in: ids } } });
  await h.prisma.branch.delete({ where: { id: foreignBranch.id } });
  await h.close();
}, 60_000);

// 10.000,00 ₺ in two monthly installments, the first three days overdue.
const twoInstallments = () => createActiveFile(h, '1000000', { planType: 'EQUAL', count: 2, intervalType: 'MONTHLY', firstDueDate: day(-3) });

describe('POST /interactions/draft', () => {
  it('proposes a typed draft from the stubbed model, with the file figures as context', async () => {
    const file = await twoInstallments();
    const res = await h.call(h.agent, 'POST', '/interactions/draft', {
      customerId: h.customer.id,
      fileId: file.fileId,
      rawNote: 'aradim, 15inde 2.500,50 tl odeyecek dedi maasi o gun yatiyormus',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);

    const today = istanbulToday();
    expect(res.body).toEqual({
      outcome: 'PROMISE_GIVEN',
      channel: 'PHONE',
      summary: 'Ayın 15inde ödeyeceğini söyledi.',
      promise: { promisedAt: addDays(today, 5), amount: '250050', currency: 'TRY' },
      suggestedTask: { type: 'PROMISE_FOLLOWUP', dueDate: addDays(today, 6), priority: 'NORMAL' },
      warnings: [],
      ai: { model: 'stub-model', promptVersion: 'test/v0' },
    });

    expect(calls).toHaveLength(1);
    const { context } = calls[0]!;
    expect(context.todayIso).toBe(isoDay(today));
    expect(context.file).toMatchObject({ currency: 'TRY', outstanding: '10000.00', overdue: '5000.00' });
    expect(context.file?.oldestOverdueDays).toBeGreaterThanOrEqual(3);
    expect(context.file?.nextInstallment?.amount).toBe('5000.00');
    // Nothing that identifies the debtor or the file goes to the model.
    const sent = JSON.stringify(calls[0]);
    expect(sent).not.toContain(h.customer.id);
    expect(sent).not.toContain(file.fileId);
  });

  it('writes nothing: no interaction, promise or task exists after a draft', async () => {
    const file = await twoInstallments();
    const res = await h.call(h.agent, 'POST', '/interactions/draft', { customerId: h.customer.id, fileId: file.fileId, rawNote: 'cuma 500 tl getirecek' });
    expect(res.status).toBe(200);
    expect(await h.prisma.interaction.count({ where: { customerId: h.customer.id } })).toBe(0);
    expect(await h.prisma.paymentPromise.count({ where: { customerId: h.customer.id } })).toBe(0);
    expect(await h.prisma.collectionTask.count({ where: { customerId: h.customer.id, type: 'PROMISE_FOLLOWUP' } })).toBe(0);
  });

  it('redacts identifiers before the note leaves, and says so', async () => {
    const res = await h.call(h.agent, 'POST', '/interactions/draft', {
      customerId: h.customer.id,
      rawNote: 'TC 12345678901 teyit, yeni no 0532 123 45 67, cuma odeyecek',
    });
    expect(res.status).toBe(200);
    expect(calls[0]!.note).toBe('TC [TCKN] teyit, yeni no [TELEFON], cuma odeyecek');
    expect(res.body['warnings']).toEqual(['NOTE_REDACTED']);
  });

  it('without a file: no file context, no currency, no balance check', async () => {
    setExtractor(stub({ promise: { date: isoDay(addDays(istanbulToday(), 1)), amount: '999999' } }));
    const res = await h.call(h.agent, 'POST', '/interactions/draft', { customerId: h.customer.id, rawNote: 'yarin 999999 tl odeyecek' });
    expect(res.status).toBe(200);
    expect(calls[0]!.context.file).toBeNull();
    expect(res.body['promise']).toMatchObject({ amount: '99999900', currency: null });
    expect(res.body['warnings']).toEqual([]);
  });

  it('drops what fails the checks and keeps the rest, with warnings', async () => {
    const file = await twoInstallments();
    setExtractor(
      stub({
        promise: { date: isoDay(addDays(istanbulToday(), -1)), amount: '10000.01' },
        suggestedTask: { type: 'OVERDUE_CALL', dueDate: 'yarın', priority: 'HIGH' },
      }),
    );
    const res = await h.call(h.agent, 'POST', '/interactions/draft', { customerId: h.customer.id, fileId: file.fileId, rawNote: 'dun odeyecekti, hepsini yatiracakmis' });
    expect(res.status).toBe(200);
    expect(res.body['promise']).toEqual({ promisedAt: null, amount: '1000001', currency: 'TRY' });
    expect(res.body['suggestedTask']).toEqual({ type: 'OVERDUE_CALL', dueDate: null, priority: 'HIGH' });
    expect(res.body['warnings']).toEqual(['PROMISE_DATE_IN_PAST', 'PROMISE_EXCEEDS_BALANCE', 'TASK_DATE_INVALID']);
  });

  it('availability reflects whether the assistant is switched on', async () => {
    expect((await h.call(h.agent, 'GET', '/interactions/draft/availability')).body).toEqual({ enabled: true });
    setExtractor(null);
    expect((await h.call(h.agent, 'GET', '/interactions/draft/availability')).body).toEqual({ enabled: false });
    expect((await h.call(admin, 'GET', '/interactions/draft/availability')).status).toBe(403);
  });

  it('503 AI_ASSIST_DISABLED when the feature is off', async () => {
    setExtractor(null);
    const res = await h.call(h.agent, 'POST', '/interactions/draft', { customerId: h.customer.id, rawNote: 'ulasilamadi' });
    expect(res.status).toBe(503);
    expect(res.body.error?.code).toBe('AI_ASSIST_DISABLED');
  });

  it('503 AI_UNAVAILABLE when the provider fails', async () => {
    const { ServiceUnavailableError } = await import('../src/security/errors.js');
    setExtractor(async () => {
      throw new ServiceUnavailableError('AI_UNAVAILABLE', 'down');
    });
    const res = await h.call(h.agent, 'POST', '/interactions/draft', { customerId: h.customer.id, rawNote: 'ulasilamadi' });
    expect(res.status).toBe(503);
    expect(res.body.error?.code).toBe('AI_UNAVAILABLE');
  });

  it('scope: another branch gets 404, a file of another customer gets 404 — and the model is never called', async () => {
    const file = await twoInstallments();
    const foreign = await h.call(foreignAgent, 'POST', '/interactions/draft', { customerId: h.customer.id, rawNote: 'ulasilamadi' });
    expect(foreign.status).toBe(404);

    const firstCustomer = h.customer.id;
    await h.freshCustomer();
    const mismatched = await h.call(h.agent, 'POST', '/interactions/draft', { customerId: h.customer.id, fileId: file.fileId, rawNote: 'ulasilamadi' });
    expect(mismatched.status).toBe(404);
    expect(firstCustomer).not.toBe(h.customer.id);

    expect(calls).toHaveLength(0);
  });

  it('SYSTEM_ADMIN is refused and the model is never called', async () => {
    const res = await h.call(admin, 'POST', '/interactions/draft', { customerId: h.customer.id, rawNote: 'ulasilamadi' });
    expect(res.status).toBe(403);
    expect(calls).toHaveLength(0);
  });

  it.each([
    [{ rawNote: 'ok' }, 'note too short'],
    [{ rawNote: 'x'.repeat(1001) }, 'note too long'],
    [{ rawNote: '   ab   ' }, 'note is whitespace-padded but too short'],
    [{}, 'note missing'],
  ] as const)('400 when %j (%s)', async (body, _why) => {
    const res = await h.call(h.agent, 'POST', '/interactions/draft', { customerId: h.customer.id, ...body });
    expect(res.status).toBe(400);
    expect(calls).toHaveLength(0);
  });
});
