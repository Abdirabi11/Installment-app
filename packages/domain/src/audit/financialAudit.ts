import type { FinancialAuditAction, FinancialAuditDetails } from '@alacak-takip/shared';















export type FinancialAuditRowInput = {
  readonly action: FinancialAuditAction;
  readonly newValue: unknown;
  readonly note: string | null;
  
  
  
  readonly entityAmount: bigint | null;
};

export type FinancialAuditPresentation = {
  readonly amount: bigint | null;
  readonly reason: string | null;
  readonly details: FinancialAuditDetails;
};

const MINOR_UNITS = /^\d+$/;
const LIRA_DECIMAL = /^(\d+)(?:\.(\d{1,2}))?$/;

const field = (value: unknown, key: string): unknown =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>)[key] : undefined;

const text = (value: unknown, key: string): string | null => {
  const v = field(value, key);
  return typeof v === 'string' && v.trim().length > 0 ? v : null;
};

const count = (value: unknown, key: string): number | undefined => {
  const v = field(value, key);
  if (Array.isArray(v)) return v.length;
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : undefined;
};


export const parseMinorUnits = (value: unknown): bigint | null =>
  typeof value === 'string' && MINOR_UNITS.test(value) ? BigInt(value) : null;


export const parseLiraDecimal = (value: unknown): bigint | null => {
  if (typeof value !== 'string') return null;
  const m = LIRA_DECIMAL.exec(value);
  if (!m?.[1]) return null;
  return BigInt(m[1]) * 100n + BigInt((m[2] ?? '').padEnd(2, '0'));
};

const reasonOf = (input: FinancialAuditRowInput): string | null => {
  const note = input.note !== null && input.note.trim().length > 0 ? input.note : null;
  return text(input.newValue, 'reason') ?? note;
};


const details = (d: { [K in keyof FinancialAuditDetails]: FinancialAuditDetails[K] | undefined | null }): FinancialAuditDetails => {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(d)) if (v !== undefined && v !== null) out[k] = v;
  return out as FinancialAuditDetails;
};

const positiveMinorString = (value: unknown): string | undefined => {
  const n = parseMinorUnits(value);
  return n !== null && n > 0n ? n.toString() : undefined;
};

export const presentFinancialAuditRow = (input: FinancialAuditRowInput): FinancialAuditPresentation => {
  const v = input.newValue;
  const reason = reasonOf(input);
  switch (input.action) {
    case 'collection.post':
      return {
        amount: parseMinorUnits(field(v, 'amount')),
        reason,
        details: details({ allocationCount: count(v, 'allocations'), mode: text(v, 'mode') }),
      };
    case 'collection.cancel':
      return { amount: input.entityAmount, reason, details: details({ allocationCount: count(v, 'reversedAllocations') }) };
    case 'collection.correct':
      return { amount: input.entityAmount, reason, details: details({ replacesCollectionId: text(v, 'replacesId') }) };
    case 'refund.issue':
      return { amount: parseMinorUnits(field(v, 'amount')), reason, details: {} };
    case 'advance.apply':
      return { amount: parseMinorUnits(field(v, 'appliedAmount')), reason, details: details({ allocationCount: count(v, 'allocations') }) };
    case 'file.create':
      return {
        amount: parseMinorUnits(field(v, 'totalAmount')),
        reason,
        details: details({ downPayment: positiveMinorString(field(v, 'downPayment')) }),
      };
    case 'file.cancel':
      return { amount: parseMinorUnits(field(v, 'debtReversed')), reason, details: {} };
    case 'plan.activate':
      return {
        amount: input.entityAmount,
        reason,
        details: details({ installmentCount: count(v, 'installmentCount'), downPayment: positiveMinorString(field(v, 'downPayment')) }),
      };
    case 'ledger.debt_backfill':
      return { amount: parseLiraDecimal(field(v, 'debit')), reason, details: {} };
  }
};
