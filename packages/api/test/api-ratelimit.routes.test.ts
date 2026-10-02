import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { setupHarness, type Actor, type Harness } from './support/moneyHarness.js';

// §6.4 — the general API tier. Authenticated traffic is limited per user
// (300/min), never per IP: every request here comes from 127.0.0.1, which
// stands in for one branch office's shared public IP. Traffic without a
// valid access token falls into a per-IP bucket (300/min) instead.
let h: Harness;
let PER_USER: number;
let PER_IP: number;

const PATH = '/lookups/branches';
// Signature fails verification: this is unauthenticated traffic.
const forged: Actor = { id: 'forged', sessionId: 'forged', token: 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ4In0.bm90LWEtc2lnbmF0dXJl' };

// Status only: the limiter's 429 body is plain text, not JSON, so these go
// around h.call (which parses every body).
const get = async (actor: Actor): Promise<number> => {
  const res = await fetch(`${h.baseUrl}${PATH}`, { headers: { authorization: `Bearer ${actor.token}` } });
  await res.arrayBuffer();
  return res.status;
};

const burst = async (actor: Actor, count: number): Promise<number[]> => {
  const statuses: number[] = [];
  // Batches of 25 in parallel: like an SPA page firing several fetches at once.
  for (let done = 0; done < count; done += 25) {
    statuses.push(...(await Promise.all(Array.from({ length: Math.min(25, count - done) }, () => get(actor)))));
  }
  return statuses;
};

beforeAll(async () => {
  h = await setupHarness('APIRL');
  ({ API_PER_MINUTE_PER_USER: PER_USER, UNAUTHENTICATED_PER_MINUTE_PER_IP: PER_IP } = await import(
    '../src/middlewares/rateLimit.middleware.js'
  ));
}, 120_000);

beforeEach(async () => {
  await h.resetRateLimits();
});

afterAll(async () => {
  await h.close();
}, 60_000);

describe('§6.4 general API: 300 per minute per user, not per IP', () => {
  it('colleagues behind one shared IP do not use up each other’s budget', async () => {
    expect(PER_USER).toBe(300);
    // 3 × 250 = 750 requests from one IP — far past any single 300 bucket.
    const statuses = (await Promise.all([burst(h.agent, 250), burst(h.manager, 250), burst(h.accounting, 250)])).flat();
    expect(statuses).toHaveLength(750);
    expect(statuses.filter((s) => s === 429)).toHaveLength(0);
  });

  it('one user past 300 in a minute gets 429, and only that user', async () => {
    const statuses = await burst(h.agent, PER_USER + 1);
    expect(statuses.filter((s) => s === 429)).toHaveLength(1);
    expect(await get(h.agent)).toBe(429);
    expect(await get(h.manager)).not.toBe(429);
  });
});

describe('§6.4 traffic without a valid access token: 300 per minute per IP', () => {
  it('a forged token buys no per-user bucket: the 301st request from the IP gets 429', async () => {
    expect(PER_IP).toBe(300);
    const statuses = await burst(forged, PER_IP + 1);
    expect(statuses.filter((s) => s === 401)).toHaveLength(PER_IP);
    expect(statuses.filter((s) => s === 429)).toHaveLength(1);
  });

  it('an exhausted per-IP bucket does not stop authenticated colleagues on that IP', async () => {
    await burst(forged, PER_IP + 1);
    expect(await get(h.agent)).not.toBe(429);
  });
});
