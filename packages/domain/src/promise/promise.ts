export type PromiseOutcome = 'KEPT' | 'PARTIALLY_KEPT' | 'BROKEN';






export const evaluatePromiseOutcome = (promisedAmount: bigint, collectedAmount: bigint): PromiseOutcome => {
  if (promisedAmount <= 0n) {
    
    
    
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
