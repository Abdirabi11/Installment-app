import { err, ok, type Result } from '../result.js';
import { addDays, addMonthsWithAnchor, compareLocalDate, type LocalDate } from './localDate.js';

export type PlanType = 'EQUAL' | 'CUSTOM' | 'HYBRID';
export type IntervalType = 'WEEKLY' | 'BIWEEKLY' | 'MONTHLY' | 'BIMONTHLY' | 'QUARTERLY' | 'CUSTOM';

export type ScheduleLine = { readonly seq: number; readonly dueDate: LocalDate; readonly amount: bigint };

export type CustomLineInput = { readonly dueDate: LocalDate; readonly amount: bigint };

export type GenerateScheduleInput = {
  readonly totalAmount: bigint;
  readonly downPayment: bigint;
  readonly planType: PlanType;
  readonly count: number;
  readonly intervalType: IntervalType;
  readonly firstDueDate: LocalDate;
  readonly fixedDueDay?: number;
  readonly customLines?: readonly CustomLineInput[];
};

export type ScheduleErrorCode =
  | 'INVALID_COUNT'
  | 'NEGATIVE_DOWN_PAYMENT'
  | 'DOWN_PAYMENT_EXCEEDS_TOTAL'
  | 'INVALID_FIXED_DUE_DAY'
  | 'UNSUPPORTED_INTERVAL_FOR_AUTO_STEPPING'
  | 'CUSTOM_LINES_REQUIRED'
  | 'CUSTOM_LINE_NON_POSITIVE_AMOUNT'
  | 'CUSTOM_LINES_NOT_ASCENDING'
  | 'CUSTOM_LINES_COUNT_MISMATCH'
  | 'HYBRID_LEADING_LINES_EXCEED_COUNT'
  | 'HYBRID_FIRST_DUE_DATE_BEFORE_LEADING_LINES';

export type ScheduleError = { readonly code: ScheduleErrorCode; readonly message: string };

const stepDaysForInterval = (intervalType: IntervalType): number | null => {
  switch (intervalType) {
    case 'WEEKLY':
      return 7;
    case 'BIWEEKLY':
      return 14;
    default:
      return null;
  }
};

const stepMonthsForInterval = (intervalType: IntervalType): number | null => {
  switch (intervalType) {
    case 'MONTHLY':
      return 1;
    case 'BIMONTHLY':
      return 2;
    case 'QUARTERLY':
      return 3;
    default:
      return null;
  }
};

// Generates `count` due dates starting at firstDueDate, stepping by
// intervalType — §8 fixed-due-day rule applies to month-based intervals.
const generateDueDates = (
  firstDueDate: LocalDate,
  count: number,
  intervalType: IntervalType,
  fixedDueDay: number | undefined,
): Result<LocalDate[], ScheduleError> => {
  const days = stepDaysForInterval(intervalType);
  if (days !== null) {
    return ok(Array.from({ length: count }, (_, i) => addDays(firstDueDate, days * i)));
  }

  const months = stepMonthsForInterval(intervalType);
  if (months !== null) {
    const anchorDay = fixedDueDay ?? firstDueDate.day;
    if (!Number.isInteger(anchorDay) || anchorDay < 1 || anchorDay > 31) {
      return err({ code: 'INVALID_FIXED_DUE_DAY', message: 'fixedDueDay must be an integer between 1 and 31' });
    }
    return ok(Array.from({ length: count }, (_, i) => addMonthsWithAnchor(firstDueDate, months * i, anchorDay)));
  }

  return err({
    code: 'UNSUPPORTED_INTERVAL_FOR_AUTO_STEPPING',
    message: `intervalType '${intervalType}' has no automatic date-stepping rule; supply CUSTOM lines instead`,
  });
};

// §7.1/§10 — EQUAL: floor((total-down)/n) per line, remainder strictly on
// the first installment. bigint division truncates toward zero, which is
// floor() for the non-negative balances this is always called with.
const splitEqualAmounts = (balance: bigint, count: number): bigint[] => {
  const base = balance / BigInt(count);
  const remainder = balance - base * BigInt(count);
  return Array.from({ length: count }, (_, i) => (i === 0 ? base + remainder : base));
};

const validateCustomLines = (
  lines: readonly CustomLineInput[] | undefined,
): Result<CustomLineInput[], ScheduleError> => {
  if (!lines || lines.length === 0) {
    return err({ code: 'CUSTOM_LINES_REQUIRED', message: 'customLines is required and must be non-empty' });
  }
  for (const line of lines) {
    if (line.amount <= 0n) {
      return err({ code: 'CUSTOM_LINE_NON_POSITIVE_AMOUNT', message: 'Every custom line amount must be positive' });
    }
  }
  for (let i = 1; i < lines.length; i++) {
    const prev = lines[i - 1];
    const curr = lines[i];
    if (prev && curr && compareLocalDate(prev.dueDate, curr.dueDate) >= 0) {
      return err({ code: 'CUSTOM_LINES_NOT_ASCENDING', message: 'customLines dueDates must be strictly ascending' });
    }
  }
  return ok([...lines]);
};

export const scheduleTotal = (lines: readonly ScheduleLine[]): bigint => lines.reduce((sum, l) => sum + l.amount, 0n);

// Pure. No I/O, no Date.now(), no Math.random() — the most heavily tested
// code in the system after allocate(). §7, §10.
export const generateSchedule = (input: GenerateScheduleInput): Result<ScheduleLine[], ScheduleError> => {
  if (!Number.isInteger(input.count) || input.count < 1) {
    return err({ code: 'INVALID_COUNT', message: 'count must be a positive integer' });
  }
  if (input.downPayment < 0n) {
    return err({ code: 'NEGATIVE_DOWN_PAYMENT', message: 'downPayment cannot be negative' });
  }
  if (input.downPayment > input.totalAmount) {
    return err({ code: 'DOWN_PAYMENT_EXCEEDS_TOTAL', message: 'downPayment cannot exceed totalAmount' });
  }

  // §7.2 — CUSTOM: lines verbatim, only structurally validated here. The
  // INV-1 equality check (down + Σ lines === total) is enforced separately,
  // at plan activation (see plan.service.ts), not by this preview-time call.
  if (input.planType === 'CUSTOM') {
    const validated = validateCustomLines(input.customLines);
    if (!validated.ok) return validated;
    if (validated.value.length !== input.count) {
      return err({
        code: 'CUSTOM_LINES_COUNT_MISMATCH',
        message: `count (${input.count}) does not match the number of customLines (${validated.value.length})`,
      });
    }
    return ok(validated.value.map((line, i) => ({ seq: i + 1, dueDate: line.dueDate, amount: line.amount })));
  }

  if (input.planType === 'EQUAL') {
    const balance = input.totalAmount - input.downPayment;
    const dueDates = generateDueDates(input.firstDueDate, input.count, input.intervalType, input.fixedDueDay);
    if (!dueDates.ok) return dueDates;
    const amounts = splitEqualAmounts(balance, input.count);
    return ok(dueDates.value.map((dueDate, i) => ({ seq: i + 1, dueDate, amount: amounts[i] as bigint })));
  }

  // §7.3 — HYBRID: explicit leading lines (customLines), then EQUAL over the
  // remaining balance. firstDueDate anchors the EQUAL tail specifically —
  // it must not precede the last leading line.
  const leadingValidated = validateCustomLines(input.customLines);
  if (!leadingValidated.ok) return leadingValidated;
  const leading = leadingValidated.value;

  if (leading.length >= input.count) {
    return err({
      code: 'HYBRID_LEADING_LINES_EXCEED_COUNT',
      message: 'customLines must be fewer than count so at least one EQUAL line remains',
    });
  }

  const lastLeading = leading[leading.length - 1] as CustomLineInput;
  if (compareLocalDate(input.firstDueDate, lastLeading.dueDate) < 0) {
    return err({
      code: 'HYBRID_FIRST_DUE_DATE_BEFORE_LEADING_LINES',
      message: 'firstDueDate (start of the EQUAL tail) must not precede the last customLine date',
    });
  }

  const leadingTotal = leading.reduce((sum, l) => sum + l.amount, 0n);
  const equalCount = input.count - leading.length;
  const balance = input.totalAmount - input.downPayment - leadingTotal;
  if (balance < 0n) {
    return err({ code: 'DOWN_PAYMENT_EXCEEDS_TOTAL', message: 'downPayment + leading lines exceed totalAmount' });
  }

  const tailDueDates = generateDueDates(input.firstDueDate, equalCount, input.intervalType, input.fixedDueDay);
  if (!tailDueDates.ok) return tailDueDates;
  const tailAmounts = splitEqualAmounts(balance, equalCount);

  const leadingLines = leading.map((l, i) => ({ seq: i + 1, dueDate: l.dueDate, amount: l.amount }));
  const tailLines = tailDueDates.value.map((dueDate, i) => ({
    seq: leading.length + i + 1,
    dueDate,
    amount: tailAmounts[i] as bigint,
  }));
  return ok([...leadingLines, ...tailLines]);
};
