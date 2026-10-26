// Mirrors packages/api/src/services/financialReads.service.ts and
// financial.service.ts's ApplyAdvanceDto. Money: minor-unit strings.
export type AdvanceStatus = 'AVAILABLE' | 'USED' | 'VOIDED';

export type CustomerAdvance = {
  id: string;
  currency: string;
  amount: string;
  usedAmount: string;
  available: string;
  status: AdvanceStatus;
  createdAt: string;
  voidedAt: string | null;
  source: { collectionId: string; receiptNo: string; fileId: string; fileNo: string } | null;
};

export type CustomerAdvances = {
  customerId: string;
  balances: Array<{ currency: string; available: string }>;
  items: CustomerAdvance[];
};

export type ApplyAdvanceResult = {
  collectionId: string;
  advanceId: string;
  fileId: string;
  appliedAmount: string;
  unappliedRemainder: string;
  allocations: Array<{ installmentId: string; amount: string }>;
};

export const availableIn = (advances: CustomerAdvances | undefined, currency: string): bigint =>
  BigInt(advances?.balances.find((b) => b.currency === currency)?.available ?? '0');
