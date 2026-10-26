export type PromiseOutcome = 'KEPT' | 'PARTIALLY_KEPT' | 'BROKEN';

// §12.2 promise-evaluator (00:20) / §23. Pure: given what was promised and
// what was actually collected in the promise's observation window, decide
// the outcome. The service layer computes collectedAmount (sum of
// Collection rows for the customer between interviewAt and promisedAt) and
// supplies it here — no I/O, no Date.now().
export const evaluatePromiseOutcome = (promisedAmount: bigint, collectedAmount: bigint): PromiseOutcome => {
  if (promisedAmount <= 0n) {
    // A promise for zero (or less) is vacuously satisfied — nothing to fall
    // short of. Not expected in practice (promise creation should validate
    // amount > 0), but the function stays total rather than throwing.
    return 'KEPT';
  }
  if (collectedAmount <= 0n) {
    return 'BROKEN';
  }
  if (collectedAmount >= promisedAmount) {
    return 'KEPT';
  }
  return 'PARTIALLY_KEPT';
};
