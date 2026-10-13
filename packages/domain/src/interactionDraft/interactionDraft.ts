import type {
  ChannelInput,
  InteractionDraftWarning,
  InteractionOutcomeInput,
  TaskPriorityInput,
  TaskTypeInput,
} from '@alacak-takip/shared';

import { addDays, compareLocalDate, daysInMonth, type LocalDate } from '../schedule/localDate.js';

// ══════════ Görüşme Asistanı — pure half ══════════
// The API asks a language model to turn an agent's free-text call note into
// a proposed interaction / promise / task. Everything the model returns is
// untrusted input: this module is where it becomes typed values — money as
// bigint kuruş, dates as LocalDate — or is dropped with a warning. The model
// never does arithmetic and never sees the customer's identity; it only
// transcribes what the agent wrote.

// ── Redaction before egress (KVKK) ─────────────────────────────────────────
// The note leaves our infrastructure, so identifiers it happens to contain
// are replaced first. The model needs none of them to classify a call.
// Names are not detectable by pattern; the customer's own name and file
// number are never sent (the caller builds the context without them).
const REDACTIONS: ReadonlyArray<readonly [RegExp, string]> = [
  [/[^\s@]+@[^\s@]+\.[^\s@]+/g, '[E-POSTA]'],
  // TR IBAN: "TR" + 24 digits, optionally grouped with spaces.
  [/\bTR(?:\s?\d){24}(?!\d)/gi, '[IBAN]'],
  // Card numbers: 16 digits, optionally grouped with spaces or dashes.
  [/(?<!\d)(?:\d[ -]?){15}\d(?!\d)/g, '[KART]'],
  // Turkish mobile: +90 / 0 prefix optional, 5xx, then 7 digits.
  [/(?<!\d)(?:\+?90[\s-]?)?\(?0?5\d{2}\)?[\s-]?\d{3}[\s-]?\d{2}[\s-]?\d{2}(?!\d)/g, '[TELEFON]'],
  // TCKN: 11 digits, first digit non-zero.
  [/(?<!\d)[1-9]\d{10}(?!\d)/g, '[TCKN]'],
];

export type RedactionResult = { readonly text: string; readonly redacted: boolean };

export const redactForLlm = (text: string): RedactionResult => {
  let out = text;
  for (const [pattern, replacement] of REDACTIONS) {
    out = out.replace(pattern, replacement);
  }
  return { text: out, redacted: out !== text };
};

// ── Parsing model output ───────────────────────────────────────────────────

// The model is told to write amounts exactly as the debtor stated them,
// normalized to "15000" or "15000.50" (dot decimal, no thousands separator).
// Anything else is rejected rather than guessed at: "15.000" is ambiguous
// between fifteen thousand (Turkish grouping) and fifteen.
const LIRA_AMOUNT = /^(\d{1,13})(?:\.(\d{1,2}))?$/;

// Major-unit decimal string -> bigint kuruş, without ever touching a float.
export const parseLiraAmount = (value: string): bigint | null => {
  const match = LIRA_AMOUNT.exec(value.trim());
  if (!match) return null;
  const [, whole, fraction] = match;
  if (whole === undefined) return null;
  return BigInt(whole) * 100n + BigInt((fraction ?? '').padEnd(2, '0'));
};

// The inverse, for figures the model is shown as context: 8400000n ->
// "84000.00". Same notation the model is asked to write back.
export const formatLiraAmount = (kurus: bigint): string => {
  const sign = kurus < 0n ? '-' : '';
  const abs = kurus < 0n ? -kurus : kurus;
  return `${sign}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`;
};

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export const parseIsoLocalDate = (value: string): LocalDate | null => {
  const match = ISO_DATE.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
    return null;
  }
  return { year, month, day };
};

// ── Normalization ──────────────────────────────────────────────────────────

// Shape the API has already validated against the structured-output schema
// (enums are enums, strings are strings). Values inside the strings are
// still unchecked.
export type RawInteractionDraft = {
  readonly outcome: InteractionOutcomeInput;
  readonly channel: ChannelInput | null;
  readonly summary: string;
  readonly promise: { readonly date: string | null; readonly amount: string | null } | null;
  readonly suggestedTask: {
    readonly type: TaskTypeInput;
    readonly dueDate: string | null;
    readonly priority: TaskPriorityInput;
  } | null;
};

export type InteractionDraftContext = {
  // İstanbul calendar day the agent is working in.
  readonly today: LocalDate;
  // A promise further out than this is not a promise worth recording.
  readonly maxPromiseDays: number;
  // Open balance of the file in kuruş, when a file was given.
  readonly outstanding: bigint | null;
  // Whether redactForLlm changed the note, so the agent is told.
  readonly noteRedacted: boolean;
};

export type InteractionDraft = {
  readonly outcome: InteractionOutcomeInput;
  readonly channel: ChannelInput | null;
  readonly summary: string;
  readonly promise: { readonly promisedAt: LocalDate | null; readonly amount: bigint | null } | null;
  readonly suggestedTask: {
    readonly type: TaskTypeInput;
    readonly dueDate: LocalDate | null;
    readonly priority: TaskPriorityInput;
  } | null;
  readonly warnings: readonly InteractionDraftWarning[];
};

// Interaction.note's limit (createInteractionSchema).
export const DRAFT_SUMMARY_MAX_LENGTH = 2000;

// Every field that fails a check is set to null — the agent fills it in —
// and a warning says why. Nothing is corrected or invented.
export const normalizeInteractionDraft = (raw: RawInteractionDraft, ctx: InteractionDraftContext): InteractionDraft => {
  const warnings: InteractionDraftWarning[] = [];
  if (ctx.noteRedacted) warnings.push('NOTE_REDACTED');

  let promise: InteractionDraft['promise'] = null;
  if (raw.promise !== null) {
    let promisedAt: LocalDate | null = null;
    if (raw.promise.date === null) {
      warnings.push('PROMISE_DATE_MISSING');
    } else {
      const parsed = parseIsoLocalDate(raw.promise.date);
      if (parsed === null) {
        warnings.push('PROMISE_DATE_INVALID');
      } else if (compareLocalDate(parsed, ctx.today) < 0) {
        warnings.push('PROMISE_DATE_IN_PAST');
      } else if (compareLocalDate(parsed, addDays(ctx.today, ctx.maxPromiseDays)) > 0) {
        warnings.push('PROMISE_DATE_TOO_FAR');
      } else {
        promisedAt = parsed;
      }
    }

    let amount: bigint | null = null;
    if (raw.promise.amount === null) {
      warnings.push('PROMISE_AMOUNT_MISSING');
    } else {
      const parsed = parseLiraAmount(raw.promise.amount);
      if (parsed === null || parsed <= 0n) {
        warnings.push('PROMISE_AMOUNT_INVALID');
      } else {
        amount = parsed;
        // Kept, not dropped: the debtor may be paying more than one file,
        // but the agent should look before saving.
        if (ctx.outstanding !== null && parsed > ctx.outstanding) warnings.push('PROMISE_EXCEEDS_BALANCE');
      }
    }
    promise = { promisedAt, amount };
  }

  let suggestedTask: InteractionDraft['suggestedTask'] = null;
  if (raw.suggestedTask !== null) {
    let dueDate: LocalDate | null = null;
    if (raw.suggestedTask.dueDate !== null) {
      const parsed = parseIsoLocalDate(raw.suggestedTask.dueDate);
      if (parsed === null) {
        warnings.push('TASK_DATE_INVALID');
      } else if (compareLocalDate(parsed, ctx.today) < 0) {
        warnings.push('TASK_DATE_IN_PAST');
      } else {
        dueDate = parsed;
      }
    }
    suggestedTask = { type: raw.suggestedTask.type, dueDate, priority: raw.suggestedTask.priority };
  }

  return {
    outcome: raw.outcome,
    channel: raw.channel,
    summary: raw.summary.trim().slice(0, DRAFT_SUMMARY_MAX_LENGTH),
    promise,
    suggestedTask,
    warnings,
  };
};
