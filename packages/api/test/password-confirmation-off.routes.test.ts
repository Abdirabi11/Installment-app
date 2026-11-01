import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createActiveFile, day, post, setupHarness, type Harness } from './support/moneyHarness.js';

// CONFIRM_PASSWORD_FOR_SENSITIVE_ACTIONS=false: the check is off. The field
// is still accepted — and still stripped before validation, idempotency and
// the handler — so a client that always sends it keeps working.
process.env['CONFIRM_PASSWORD_FOR_SENSITIVE_ACTIONS'] = 'false';

let h: Harness;
const PLAN = { planType: 'EQUAL' as const, count: 3, intervalType: 'MONTHLY' as const, firstDueDate: day(10) };

beforeAll(async () => {
  h = await setupHarness('PWCONFIRMOFF');
}, 60_000);

afterAll(async () => {
  await h.close();
}, 60_000);

describe('password confirmation switched off', () => {
  it('a sensitive action goes through without a password, and with any password', async () => {
    const file = await createActiveFile(h, '90000', PLAN);
    const first = (await post(h, h.agent, file.fileId, { amount: '30000' })).body['id'] as string;
    const second = (await post(h, h.agent, file.fileId, { amount: '10000' })).body['id'] as string;

    const without = await h.call(h.accounting, 'POST', `/collections/${first}/cancel`, { reason: 'yanlış dosyaya girilmiş' });
    expect(without.status, JSON.stringify(without.body)).toBe(200);
    const withWrong = await h.call(h.accounting, 'POST', `/collections/${second}/cancel`, { reason: 'yanlış dosyaya girilmiş', confirmPassword: 'anything at all' });
    expect(withWrong.status, JSON.stringify(withWrong.body)).toBe(200);
    expect(await h.prisma.auditLog.count({ where: { userId: h.accounting.id, action: 'auth.password_confirmation_failed' } })).toBe(0);
  });

  it('login tells the web the check is off', async () => {
    const { hashPassword } = await import('../src/security/password.js');
    const user = await h.prisma.user.update({ where: { id: h.accounting.id }, data: { passwordHash: await hashPassword('Kapalı-Parola-2026!') } });
    const res = await fetch(`${h.baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: user.email, password: 'Kapalı-Parola-2026!' }),
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { user: Record<string, unknown> }).user['confirmPasswordForSensitiveActions']).toBe(false);
  });

  it('the setting defaults to true and accepts only "true" / "false"', async () => {
    const { envSchema } = await import('../src/config/env.js');
    const flag = envSchema.innerType().shape.CONFIRM_PASSWORD_FOR_SENSITIVE_ACTIONS;
    expect(flag.parse(undefined)).toBe(true);
    expect(flag.parse('false')).toBe(false);
    expect(flag.parse('true')).toBe(true);
    expect(flag.safeParse('yes').success).toBe(false);
  });
});
