import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { setupHarness, type Harness } from './support/moneyHarness.js';
import { uniqueTestPhone } from './support/identity.js';

// KVKK: identity numbers (T.C. Kimlik, passport, tax) never travel in a URL
// and never reach the logs. Lookups by them are POST /customers/search with
// the number in the body; GET /customers refuses them outright.
let h: Harness;
let logged: string[];
let restore: () => void;

// Unique per run, 11 digits.
const TCKN = `9${String(Date.now()).slice(-10)}`;

beforeAll(async () => {
  h = await setupHarness('KVKK');
  const created = await h.call(h.agent, 'POST', '/customers', {
    customerNo: `${h.tag}-TCKN`,
    type: 'INDIVIDUAL',
    fullName: `${h.tag} Kimlikli Müşteri`,
    phone: uniqueTestPhone(),
    address: 'Test Mah. No:1, İstanbul',
    branchId: h.branch.id,
    nationalId: TCKN,
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);

  // Capture everything the app logs from here on.
  const { logger } = await import('../src/observability/logger.js');
  logged = [];
  const spies = (['info', 'warn', 'error', 'debug'] as const).map((level) =>
    vi.spyOn(logger, level).mockImplementation(((obj: unknown, msg?: string) => {
      logged.push(`${JSON.stringify(obj)} ${msg ?? ''}`);
    }) as never),
  );
  restore = () => spies.forEach((s) => s.mockRestore());
}, 60_000);

afterAll(async () => {
  restore();
  await h.close();
}, 60_000);

describe('customer lookup by identity number', () => {
  it('GET /customers refuses an identity number in the URL instead of silently ignoring it', async () => {
    for (const key of ['nationalId', 'passportNo', 'taxNo']) {
      const res = await h.call(h.agent, 'GET', `/customers?${key}=${TCKN}`);
      expect(res.status, key).toBe(400);
    }
  });

  it('POST /customers/search finds the customer by the number in the body', async () => {
    const res = await h.call(h.agent, 'POST', '/customers/search', { nationalId: TCKN }, null);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const items = res.body['items'] as Array<{ customerNo: string }>;
    expect(items.map((c) => c.customerNo)).toEqual([`${h.tag}-TCKN`]);
  });

  it('respects scope: a manager of another branch cannot find it', async () => {
    const other = await h.prisma.branch.create({ data: { code: `${h.tag}-OTHER`, name: `${h.tag} Other` } });
    const { signAccessToken } = await import('../src/security/jwt.js');
    const { randomUUID } = await import('node:crypto');
    const user = await h.prisma.user.create({
      data: { email: `${h.tag.toLowerCase()}-bm2@example.com`, passwordHash: 'x', fullName: 'Other BM', role: 'BRANCH_MANAGER', branchId: other.id },
    });
    const session = await h.prisma.session.create({
      data: { userId: user.id, refreshTokenHash: `${h.tag}-${randomUUID()}`, familyId: randomUUID(), expiresAt: new Date(Date.now() + 3_600_000), mfaAt: new Date() },
    });
    const token = await signAccessToken({ sub: user.id, role: 'BRANCH_MANAGER', branchId: other.id, sessionId: session.id, mfa: true });
    const res = await h.call({ id: user.id, sessionId: session.id, token }, 'POST', '/customers/search', { nationalId: TCKN }, null);
    expect(res.status).toBe(200);
    expect(res.body['items']).toEqual([]);
    await h.prisma.session.deleteMany({ where: { userId: user.id } });
    await h.prisma.user.delete({ where: { id: user.id } });
    await h.prisma.branch.delete({ where: { id: other.id } });
  });

  it('the idempotency replay cache never holds the number in plain text', async () => {
    const rows = await h.prisma.idempotencyRecord.findMany({ where: { userId: h.agent.id } });
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(JSON.stringify(r.responseBody ?? null)).not.toContain(TCKN);
    // …and a replay still returns it to its owner.
    const key = `${h.tag}-replay`;
    const body = { customerNo: `${h.tag}-TCKN2`, type: 'INDIVIDUAL', fullName: `${h.tag} İkinci`, phone: uniqueTestPhone(), address: 'Test Mah. No:2, İstanbul', branchId: h.branch.id, nationalId: `8${TCKN.slice(1)}` };
    const first = await h.call(h.agent, 'POST', '/customers', body, key);
    const replay = await h.call(h.agent, 'POST', '/customers', body, key);
    expect([first.status, replay.status]).toEqual([201, 201]);
    expect(replay.body['nationalId']).toBe(`8${TCKN.slice(1)}`);
    const stored = await h.prisma.idempotencyRecord.findUniqueOrThrow({ where: { key: `${h.agent.id}:${key}` } }).catch(async () =>
      h.prisma.idempotencyRecord.findFirstOrThrow({ where: { userId: h.agent.id, key: { contains: key } } }),
    );
    expect(JSON.stringify(stored.responseBody)).not.toContain(TCKN.slice(1));
  });

  it('never writes the number to the logs — not from the search, not from the refused GET', async () => {
    await h.call(h.agent, 'GET', `/customers?nationalId=${TCKN}&q=x`);
    await h.call(h.agent, 'POST', '/customers/search', { nationalId: TCKN }, null);
    await new Promise((r) => setTimeout(r, 50)); // 'finish' listeners
    const requestLines = logged.filter((l) => l.includes('request completed'));
    expect(requestLines.length).toBeGreaterThan(0);
    expect(logged.filter((l) => l.includes(TCKN))).toEqual([]);
    expect(requestLines.some((l) => l.includes('"route":"/customers"'))).toBe(true);
  });

  it('an unexpected error on a request with the number in its URL does not log it either', async () => {
    const { errorMiddleware } = await import('../src/middlewares/error.middleware.js');
    const req = { originalUrl: `/customers?nationalId=${TCKN}`, method: 'GET', header: () => undefined } as never;
    const res = { getHeader: () => 'req-1', status: () => ({ json: () => undefined }), headersSent: false } as never;
    await errorMiddleware(new Error('boom'), req, res, (() => undefined) as never);
    const errorLines = logged.filter((l) => l.includes('unhandled error'));
    expect(errorLines.length).toBe(1);
    expect(errorLines[0]).not.toContain(TCKN);
    expect(errorLines[0]).toContain('"route":"/customers"');
  });
});
