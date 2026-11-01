import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { setupHarness, type Harness, type Json } from './support/moneyHarness.js';
import { uniqueTestPhone, uniqueTestTckn, uniqueTestVkn } from './support/identity.js';

// Required customer record (client, 2026-10): name, phone and address for every
// customer, a T.C. Kimlik No for a person, a Vergi No for a company. On
// create the shared schema refuses the request (400); on update the record
// the PATCH would leave behind is checked (422), so an older customer
// without these can still be edited once the edit supplies them.
let h: Harness;
let seq = 0;

beforeAll(async () => {
  h = await setupHarness('CREQ');
}, 60_000);

afterAll(async () => {
  await h.close();
}, 60_000);

const ADDRESS = 'Cumhuriyet Mah. Test Sok. No:1, Esenyurt/İstanbul';

const individual = (overrides: Record<string, unknown> = {}) => ({
  customerNo: `${h.tag}-N${++seq}`,
  type: 'INDIVIDUAL',
  fullName: `${h.tag} Hasta ${seq}`,
  phone: uniqueTestPhone(),
  nationalId: uniqueTestTckn(),
  address: ADDRESS,
  branchId: h.branch.id,
  ...overrides,
});

const withoutKey = (body: Record<string, unknown>, key: string): Record<string, unknown> => {
  const { [key]: _omitted, ...rest } = body;
  return rest;
};

// VALIDATION_ERROR's details are the ZodError issues; the field is the first path segment.
const issueFields = (body: Json): string[] => {
  const details: unknown = (body.error as { details?: unknown } | undefined)?.details;
  return Array.isArray(details) ? (details as Array<{ path: unknown[] }>).map((i) => String(i.path[0])) : [];
};

describe('create', () => {
  it('a complete individual is created', async () => {
    const body = individual();
    const res = await h.call(h.manager, 'POST', '/customers', body);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body['address']).toBe(ADDRESS);
    expect(res.body['nationalId']).toBe(body.nationalId);
  });

  it.each([
    ['fullName', 'fullName'],
    ['phone', 'phone'],
    ['address', 'address'],
    ['nationalId', 'nationalId'],
  ])('an individual without %s is refused', async (key, field) => {
    const res = await h.call(h.manager, 'POST', '/customers', withoutKey(individual(), key));
    expect(res.status).toBe(400);
    expect(res.body.error?.code).toBe('VALIDATION_ERROR');
    expect(issueFields(res.body)).toContain(field);
  });

  it('a blank (whitespace) name, address or phone is refused', async () => {
    const res = await h.call(h.manager, 'POST', '/customers', individual({ fullName: '  ', address: '   ', phone: '    ' }));
    expect(res.status).toBe(400);
    expect(issueFields(res.body)).toEqual(expect.arrayContaining(['fullName', 'address', 'phone']));
  });

  it('the name is stored trimmed', async () => {
    const res = await h.call(h.manager, 'POST', '/customers', individual({ fullName: `  ${h.tag} Boşluklu Hasta  ` }));
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body['fullName']).toBe(`${h.tag} Boşluklu Hasta`);
  });

  it('a company needs a Vergi No, not a TCKN', async () => {
    const noVkn = await h.call(h.manager, 'POST', '/customers', withoutKey(individual({ type: 'COMPANY' }), 'nationalId'));
    expect(noVkn.status).toBe(400);
    expect(issueFields(noVkn.body)).toEqual(['taxNo']);

    const ok = await h.call(h.manager, 'POST', '/customers', withoutKey(individual({ type: 'COMPANY', taxNo: uniqueTestVkn() }), 'nationalId'));
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
  });

  it('a passport does not stand in for a TCKN', async () => {
    const res = await h.call(h.manager, 'POST', '/customers', withoutKey(individual({ passportNo: 'U12345678' }), 'nationalId'));
    expect(res.status).toBe(400);
    expect(issueFields(res.body)).toEqual(['nationalId']);
  });
});

describe('update', () => {
  it('an older customer missing address and TCKN cannot be saved until the edit supplies them — the TCKN by accounting', async () => {
    await h.freshCustomer(); // inserted directly, like a record from before the rule: no address, no TCKN
    const legacy = h.customer;
    const newPhone = uniqueTestPhone();
    const phoneOnly = await h.call(h.manager, 'PATCH', `/customers/${legacy.id}`, { phone: newPhone });
    expect(phoneOnly.status).toBe(422);
    expect(phoneOnly.body.error?.code).toBe('CUSTOMER_REQUIRED_FIELDS_MISSING');
    expect(phoneOnly.body.error?.message).toContain('address');
    expect(phoneOnly.body.error?.message).toContain('nationalId');
    // Nothing was written.
    expect((await h.prisma.customer.findUniqueOrThrow({ where: { id: legacy.id } })).phone).not.toBe(newPhone);

    // Supplying the missing TCKN is an identity change: branch staff are
    // refused (EDIT_CUSTOMER_IDENTITY), accounting may.
    const byManager = await h.call(h.manager, 'PATCH', `/customers/${legacy.id}`, { phone: newPhone, address: ADDRESS, nationalId: uniqueTestTckn() });
    expect(byManager.status).toBe(403);
    expect(byManager.body.error?.code).toBe('ROLE_NOT_ELIGIBLE');
    const fixed = await h.call(h.accounting, 'PATCH', `/customers/${legacy.id}`, { phone: newPhone, address: ADDRESS, nationalId: uniqueTestTckn() });
    expect(fixed.status, JSON.stringify(fixed.body)).toBe(200);

    // Once complete, an unrelated edit goes through on its own.
    const later = await h.call(h.manager, 'PATCH', `/customers/${legacy.id}`, { notes: 'not' });
    expect(later.status, JSON.stringify(later.body)).toBe(200);
  });

  it('switching an individual to a company requires a Vergi No (and is accounting’s change to make)', async () => {
    const created = await h.call(h.manager, 'POST', '/customers', individual());
    const id = created.body['id'] as string;
    expect((await h.call(h.manager, 'PATCH', `/customers/${id}`, { type: 'COMPANY', taxNo: uniqueTestVkn() })).body.error?.code).toBe('ROLE_NOT_ELIGIBLE');
    const noVkn = await h.call(h.accounting, 'PATCH', `/customers/${id}`, { type: 'COMPANY' });
    expect(noVkn.status).toBe(422);
    expect(noVkn.body.error?.code).toBe('CUSTOMER_REQUIRED_FIELDS_MISSING');
    expect((await h.call(h.accounting, 'PATCH', `/customers/${id}`, { type: 'COMPANY', taxNo: uniqueTestVkn() })).status).toBe(200);
  });

  it('a blank name, address or phone cannot be patched in', async () => {
    const created = await h.call(h.manager, 'POST', '/customers', individual());
    const id = created.body['id'] as string;
    const res = await h.call(h.manager, 'PATCH', `/customers/${id}`, { fullName: ' ', address: '  ', phone: '' });
    expect(res.status).toBe(400);
    expect(issueFields(res.body)).toEqual(expect.arrayContaining(['fullName', 'address', 'phone']));
    expect((await h.prisma.customer.findUniqueOrThrow({ where: { id } })).fullName).toBe(created.body['fullName']);
  });
});
