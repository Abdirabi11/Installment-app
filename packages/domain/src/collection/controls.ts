import { err, ok, type Result } from '../result.js';
import { compareLocalDate, type LocalDate } from '../schedule/localDate.js';

// Posting controls (§9 / Beta hardening) — what a collection may claim about
// itself, decided before anything is written. Pure: the caller supplies
// "today", the file's opening date, the poster's authority and the limits.
//
//   - paidAt is never in the future, and never before the file existed;
//   - backdating beyond a short window rewrites history (lateness, promise
//     outcomes, which period and whose KPI the cash counts for), so only a
//     supervisor may do it, and only with a stated reason;
//   - a single collection has a ceiling;
//   - overpayment is where fabricated money becomes refundable money, so
//     staff may not flag a remainder for refund, and may bank only a small
//     remainder as an advance.

// STAFF = collection agent. SUPERVISOR = branch manager, accounting, GM.
export type PostingAuthority = 'STAFF' | 'SUPERVISOR';

export type CollectionLimits = {
  // Inclusive: paidAt may be up to this many days before today without
  // supervisor sign-off (weekend receipts, a day off).
  readonly backdateWindowDays: number;
  // Minor units. No single collection above this, whoever posts it.
  readonly maxCollectionAmount: bigint;
  // Minor units. The largest remainder STAFF may bank as an advance.
  readonly staffOverpaymentLimit: bigint;
};

export type CollectionControlInput = {
  readonly amount: bigint;
  readonly remainder: bigint;
  readonly disposition: 'ADVANCE' | 'REFUND' | 'OFFSET' | null;
  readonly paidAt: LocalDate;
  readonly today: LocalDate;
  readonly fileOpenedOn: LocalDate;
  readonly authority: PostingAuthority;
  readonly backdateReason: string | null;
  readonly limits: CollectionLimits;
};

export type CollectionControlCode =
  | 'PAID_AT_IN_FUTURE'
  | 'PAID_AT_BEFORE_FILE'
  | 'BACKDATE_REQUIRES_SUPERVISOR'
  | 'BACKDATE_REASON_REQUIRED'
  | 'COLLECTION_AMOUNT_OVER_LIMIT'
  | 'REFUND_DISPOSITION_REQUIRES_SUPERVISOR'
  | 'OVERPAYMENT_REQUIRES_SUPERVISOR';

export type CollectionControlError = { readonly code: CollectionControlCode; readonly message: string };

// What the audit row records about the date.
export type CollectionControlOutcome = { readonly backdatedDays: number };

export const MIN_BACKDATE_REASON_LENGTH = 10;

const epochDay = (d: LocalDate): number => Date.UTC(d.year, d.month - 1, d.day) / 86_400_000;

// Whole days from `earlier` to `later` (negative if `later` is before).
export const daysBetween = (earlier: LocalDate, later: LocalDate): number => epochDay(later) - epochDay(earlier);

export const checkCollectionControls = (input: CollectionControlInput): Result<CollectionControlOutcome, CollectionControlError> => {
  const { amount, remainder, disposition, paidAt, today, fileOpenedOn, authority, backdateReason, limits } = input;
  if (limits.backdateWindowDays < 0 || limits.maxCollectionAmount <= 0n || limits.staffOverpaymentLimit < 0n) {
    throw new RangeError('checkCollectionControls: invalid limits');
  }

  if (amount > limits.maxCollectionAmount) {
    return err({ code: 'COLLECTION_AMOUNT_OVER_LIMIT', message: `A single collection may not exceed ${limits.maxCollectionAmount} minor units` });
  }

  if (compareLocalDate(paidAt, today) > 0) {
    return err({ code: 'PAID_AT_IN_FUTURE', message: 'paidAt cannot be in the future' });
  }
  if (compareLocalDate(paidAt, fileOpenedOn) < 0) {
    return err({ code: 'PAID_AT_BEFORE_FILE', message: 'paidAt cannot be before the file was opened' });
  }
  const backdatedDays = daysBetween(paidAt, today);
  if (backdatedDays > limits.backdateWindowDays) {
    if (authority !== 'SUPERVISOR') {
      return err({
        code: 'BACKDATE_REQUIRES_SUPERVISOR',
        message: `A collection dated more than ${limits.backdateWindowDays} days ago must be posted by a branch manager, accounting or the general manager`,
      });
    }
    if ((backdateReason?.trim().length ?? 0) < MIN_BACKDATE_REASON_LENGTH) {
      return err({ code: 'BACKDATE_REASON_REQUIRED', message: `Backdating by ${backdatedDays} days requires a reason (at least ${MIN_BACKDATE_REASON_LENGTH} characters)` });
    }
  }

  if (remainder > 0n && authority !== 'SUPERVISOR') {
    if (disposition === 'REFUND') {
      return err({ code: 'REFUND_DISPOSITION_REQUIRES_SUPERVISOR', message: 'Only a branch manager, accounting or the general manager may flag an overpayment for refund' });
    }
    if (remainder > limits.staffOverpaymentLimit) {
      return err({
        code: 'OVERPAYMENT_REQUIRES_SUPERVISOR',
        message: `An overpayment above ${limits.staffOverpaymentLimit} minor units must be posted by a branch manager, accounting or the general manager`,
      });
    }
  }

  return ok({ backdatedDays: Math.max(0, backdatedDays) });
};
