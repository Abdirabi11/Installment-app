import './setup-env.js';

import { describe, expect, it } from 'vitest';

import { CircuitBreakingSender, CircuitOpenError } from '../src/comms/circuitBreaker.js';
import { maskRecipient } from '../src/comms/mask.js';
import { renderTemplate } from '../src/comms/templates.js';
import type { MessageSender, OutboundMessage, SendResult } from '../src/comms/types.js';
import { chooseChannel } from '../src/services/notification.service.js';

const flaky = (): MessageSender & { calls: number; failing: boolean } => {
  const s = {
    channel: 'SMS' as const,
    provider: 'fake',
    calls: 0,
    failing: true,
    async send(_m: OutboundMessage): Promise<SendResult> {
      s.calls += 1;
      if (s.failing) throw new Error('provider down');
      return { provider: 'fake', providerMessageId: `id-${s.calls}` };
    },
  };
  return s;
};
const msg: OutboundMessage = { channel: 'SMS', to: '+905551112233', text: 'x' };

describe('circuit breaker', () => {
  it('opens after N consecutive failures, then fails fast without calling the provider', async () => {
    let now = 0;
    const inner = flaky();
    const breaker = new CircuitBreakingSender(inner, { failureThreshold: 3, openMs: 60_000, now: () => now });

    for (let i = 0; i < 3; i++) await expect(breaker.send(msg)).rejects.toThrow('provider down');
    expect(breaker.state).toBe('OPEN');
    expect(inner.calls).toBe(3);

    await expect(breaker.send(msg)).rejects.toBeInstanceOf(CircuitOpenError);
    await expect(breaker.send(msg)).rejects.toBeInstanceOf(CircuitOpenError);
    expect(inner.calls).toBe(3); // the dead provider was not touched again
    now += 59_999;
    await expect(breaker.send(msg)).rejects.toBeInstanceOf(CircuitOpenError);
    expect(inner.calls).toBe(3);
  });

  it('after the cool-off lets exactly one trial through: success closes it, failure re-opens it', async () => {
    let now = 0;
    const inner = flaky();
    const breaker = new CircuitBreakingSender(inner, { failureThreshold: 2, openMs: 1_000, now: () => now });
    for (let i = 0; i < 2; i++) await expect(breaker.send(msg)).rejects.toThrow();

    now += 1_000;
    expect(breaker.state).toBe('HALF_OPEN');
    await expect(breaker.send(msg)).rejects.toThrow('provider down'); // trial fails
    expect(breaker.state).toBe('OPEN');
    expect(inner.calls).toBe(3);

    now += 1_000;
    inner.failing = false;
    await expect(breaker.send(msg)).resolves.toMatchObject({ providerMessageId: 'id-4' }); // trial succeeds
    expect(breaker.state).toBe('CLOSED');
    await expect(breaker.send(msg)).resolves.toBeDefined();
  });

  it('a success before the threshold resets the failure count', async () => {
    const inner = flaky();
    const breaker = new CircuitBreakingSender(inner, { failureThreshold: 2, openMs: 1_000, now: () => 0 });
    await expect(breaker.send(msg)).rejects.toThrow();
    inner.failing = false;
    await breaker.send(msg);
    inner.failing = true;
    await expect(breaker.send(msg)).rejects.toThrow('provider down');
    expect(breaker.state).toBe('CLOSED');
  });
});

describe('recipient masking', () => {
  it('keeps enough to recognise, not enough to copy', () => {
    expect(maskRecipient('SMS', '+905551234567')).toBe('+90********67');
    expect(maskRecipient('EMAIL', 'ayse.yilmaz@example.com')).toBe('a***@example.com');
  });
});

describe('templates', () => {
  const vars = { customerName: 'Ayşe Yılmaz', amountMinor: 123456n, currency: 'TRY', date: { year: 2030, month: 3, day: 5 }, fileNo: 'F-1', receiptNo: 'R-9' };
  it('renders in the customer’s language with localised money and dates', () => {
    const tr = renderTemplate('COLLECTION_RECEIPT', 'TR', vars);
    const en = renderTemplate('COLLECTION_RECEIPT', 'EN', vars);
    expect(tr.subject).toBe('Ödemeniz alındı');
    expect(tr.text).toContain('05.03.2030');
    expect(tr.text).toMatch(/1\.234,56/);
    expect(tr.text).toContain('R-9');
    expect(en.subject).toBe('Payment received');
    expect(en.text).toContain('05/03/2030');
    expect(en.text).toMatch(/1,234\.56/);
  });
});

describe('channel choice and the İYS legal gate', () => {
  const customer = { id: 'c', fullName: 'X', phone: '+905551112233', email: 'x@example.com', communicationConsent: true, preferredLanguage: 'TR' as const, channelPreference: 'SMS' as const };

  it('automated collection SMS is blocked while the gate is off — e-mail is used instead when available', () => {
    expect(chooseChannel(customer, 'DUE_REMINDER', false)).toEqual({ channel: 'EMAIL', to: 'x@example.com' });
    expect(chooseChannel({ ...customer, email: null }, 'OVERDUE_NOTICE', false)).toEqual({ skip: 'SKIPPED_DISABLED' });
    expect(chooseChannel(customer, 'DUE_REMINDER', true)).toEqual({ channel: 'SMS', to: customer.phone });
  });

  it('a receipt is transactional: SMS is allowed even with the gate off', () => {
    expect(chooseChannel(customer, 'COLLECTION_RECEIPT', false)).toEqual({ channel: 'SMS', to: customer.phone });
  });

  it('preference EMAIL without an address falls back to SMS where allowed', () => {
    const noEmail = { ...customer, email: null, channelPreference: 'EMAIL' as const };
    expect(chooseChannel(noEmail, 'COLLECTION_RECEIPT', false)).toEqual({ channel: 'SMS', to: customer.phone });
  });
});
