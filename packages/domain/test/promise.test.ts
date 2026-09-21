import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { evaluatePromiseOutcome } from '../src/promise/promise.js';

describe('evaluatePromiseOutcome — boundaries', () => {
  it('BROKEN when nothing at all was collected', () => {
    expect(evaluatePromiseOutcome(10_000n, 0n)).toBe('BROKEN');
  });

  it('KEPT when the exact promised amount was collected', () => {
    expect(evaluatePromiseOutcome(10_000n, 10_000n)).toBe('KEPT');
  });

  it('KEPT when more than the promised amount was collected (overpayment)', () => {
    expect(evaluatePromiseOutcome(10_000n, 15_000n)).toBe('KEPT');
  });

  it('PARTIALLY_KEPT for any amount strictly between 0 and the promised amount', () => {
    expect(evaluatePromiseOutcome(10_000n, 1n)).toBe('PARTIALLY_KEPT');
    expect(evaluatePromiseOutcome(10_000n, 5_000n)).toBe('PARTIALLY_KEPT');
    expect(evaluatePromiseOutcome(10_000n, 9_999n)).toBe('PARTIALLY_KEPT');
  });

  it('the boundary just below fully kept is PARTIALLY_KEPT, not KEPT', () => {
    expect(evaluatePromiseOutcome(10_000n, 9_999n)).toBe('PARTIALLY_KEPT');
  });

  it('the boundary just above zero is PARTIALLY_KEPT, not BROKEN', () => {
    expect(evaluatePromiseOutcome(10_000n, 1n)).toBe('PARTIALLY_KEPT');
  });

  it('a promise for a single kuruş is KEPT only at exactly that amount', () => {
    expect(evaluatePromiseOutcome(1n, 0n)).toBe('BROKEN');
    expect(evaluatePromiseOutcome(1n, 1n)).toBe('KEPT');
  });

  it('a non-positive promised amount is vacuously KEPT regardless of collections', () => {
    expect(evaluatePromiseOutcome(0n, 0n)).toBe('KEPT');
    expect(evaluatePromiseOutcome(0n, 500n)).toBe('KEPT');
  });
});

describe('evaluatePromiseOutcome — property', () => {
  const promisedAmountArb = fc.bigInt({ min: 1n, max: 1_000_000_000n });

  it('collecting nothing is always BROKEN for a positive promise', () => {
    fc.assert(
      fc.property(promisedAmountArb, (promisedAmount) => {
        expect(evaluatePromiseOutcome(promisedAmount, 0n)).toBe('BROKEN');
      }),
    );
  });

  it('collecting >= the promised amount is always KEPT', () => {
    fc.assert(
      fc.property(promisedAmountArb, fc.bigInt({ min: 0n, max: 1_000_000_000n }), (promisedAmount, extra) => {
        const collectedAmount = promisedAmount + extra;
        expect(evaluatePromiseOutcome(promisedAmount, collectedAmount)).toBe('KEPT');
      }),
    );
  });

  it('collecting strictly between 0 and the promised amount is always PARTIALLY_KEPT', () => {
    fc.assert(
      fc.property(
        promisedAmountArb.filter((amount) => amount > 1n),
        (promisedAmount) =>
          fc.assert(
            fc.property(fc.bigInt({ min: 1n, max: promisedAmount - 1n }), (collectedAmount) => {
              expect(evaluatePromiseOutcome(promisedAmount, collectedAmount)).toBe('PARTIALLY_KEPT');
            }),
          ),
      ),
    );
  });

  it('is a total function over exactly the three outcomes for any non-negative inputs', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 0n, max: 1_000_000_000n }),
        fc.bigInt({ min: 0n, max: 1_000_000_000n }),
        (promisedAmount, collectedAmount) => {
          expect(['KEPT', 'PARTIALLY_KEPT', 'BROKEN']).toContain(
            evaluatePromiseOutcome(promisedAmount, collectedAmount),
          );
        },
      ),
    );
  });
});
