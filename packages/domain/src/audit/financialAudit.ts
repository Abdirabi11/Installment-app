import type { FinancialAuditAction, FinancialAuditDetails } from '@alacak-takip/shared';

// Reads one financial audit_logs row into what the audit screen shows: the
// amount the action moved, the stated reason and a few details. Each action
// stores a different newValue shape (whatever its service wrote at the
// time), so this is the one place that knows those shapes.
//
// Audit rows are history and never rewritten (INV-9). A row whose field is
// missing or malformed therefore yields null for that field rather than
// throwing: one odd historical row must not take the whole screen down.
//
// Money: bigint minor units (kuruş) in and out, never a float. Services
// write amounts as minor-unit strings ("500000" = 5.000,00 ₺); the one
// exception is the 2026-09-28 DEBT backfill migration, which wrote a lira
// decimal ("1000.00").

export type FinancialAuditRowInput = {
  readonly action: FinancialAuditAction;
  readonly newValue: unknown;
  readonly note: string | null;
  // The amount on the audited record itself, from its own table: the
  // collection for collection.cancel / collection.correct, the file total for
  // plan.activate. null when the record is gone or not applicable.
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

// "500000" → 500000n. Anything else (negative, decimal, number, missing) → null.
export const parseMinorUnits = (value: unknown): bigint | null =>
  typeof value === 'string' && MINOR_UNITS.test(value) ? BigInt(value) : null;

// "1000.00" / "1000.5" / "1000" → kuruş. Exact: string arithmetic, no float.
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

// Builds details without undefined-valued keys (exactOptionalPropertyTypes).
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
    // A due-date change moves no money: no amount, the new version's line count.
    case 'file.due_date_change':
      return { amount: null, reason, details: details({ installmentCount: count(v, 'lines') }) };
    case 'debt.reduce':
      return { amount: parseMinorUnits(field(v, 'amount')), reason, details: details({ installmentCount: count(v, 'lines'), mode: text(v, 'mode') }) };
    case 'debt.write_off':
      return { amount: parseMinorUnits(field(v, 'amount')), reason, details: {} };
  }
};
