import { describe, expect, it } from 'vitest';

import { createJoinRateLimiter, JOIN_LIMIT, JOIN_WINDOW_MS } from '../src/realtime/joinRateLimit.js';

describe('socket join rate limiter (sliding window)', () => {
  it('allows exactly `limit` joins in a window, then drops the rest', () => {
    const limiter = createJoinRateLimiter(10, 60_000);
    const results = Array.from({ length: 15 }, (_, i) => limiter.tryAcquire(1_000 + i));
    expect(results.filter(Boolean)).toHaveLength(10);
    expect(results.slice(10).every((r) => !r)).toBe(true);
  });

  it('slides: each accepted join frees its slot exactly one window later, not at a fixed boundary', () => {
    const limiter = createJoinRateLimiter(2, 1_000);
    expect(limiter.tryAcquire(0)).toBe(true);
    expect(limiter.tryAcquire(500)).toBe(true);
    expect(limiter.tryAcquire(999)).toBe(false);
    expect(limiter.tryAcquire(1_000)).toBe(true); // the t=0 join has aged out
    expect(limiter.tryAcquire(1_400)).toBe(false); // t=500 is still inside
    expect(limiter.tryAcquire(1_500)).toBe(true);
  });

  it('does not let rejected attempts extend the lockout', () => {
    const limiter = createJoinRateLimiter(1, 1_000);
    expect(limiter.tryAcquire(0)).toBe(true);
    for (let t = 1; t < 1_000; t += 50) expect(limiter.tryAcquire(t)).toBe(false);
    expect(limiter.tryAcquire(1_000)).toBe(true);
  });

  it('defaults are sized for real browsing: 30 joins per minute', () => {
    expect(JOIN_LIMIT).toBe(30);
    expect(JOIN_WINDOW_MS).toBe(60_000);
  });
});
