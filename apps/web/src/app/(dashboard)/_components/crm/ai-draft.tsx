'use client';

import type { InteractionDraftWarning, TaskPriorityInput, TaskTypeInput } from '@alacak-takip/shared';
import { useQuery } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import type { ButtonHTMLAttributes } from 'react';

import { SparkleIcon } from './icons';

import { getApiErrorCode, getApiErrorMessage } from '@/lib/errors';
import { getAiAssistAvailability } from '@/lib/interaction-api';
import type { InteractionDraft } from '@/lib/interaction-types';
import { localDateToDateInput } from '@/lib/local-date';

// ══════════ Görüşme Asistanı — shared UI pieces ══════════
// The model only proposes: everything here pre-fills a form the agent still
// reviews and submits. Fields it filled are labelled, and every warning the
// server attached is shown next to the field it concerns.

// Whether to render "AI ile Doldur" at all. Asked once per session; a 503
// AI_ASSIST_DISABLED on a click also hides the button (see isAiDisabledError).
export const useAiAssistEnabled = (): boolean => {
  const q = useQuery({ queryKey: ['ai-assist-availability'], queryFn: getAiAssistAvailability, staleTime: Infinity, retry: false });
  return q.data?.enabled === true;
};

export const isAiDisabledError = (error: unknown): boolean => getApiErrorCode(error) === 'AI_ASSIST_DISABLED';

export const aiErrorMessage = (error: unknown): string => {
  if (isAxiosError(error) && error.response?.status === 429) return 'Çok fazla AI isteği gönderildi. Birkaç dakika sonra tekrar deneyin ya da formu elle doldurun.';
  if (getApiErrorCode(error) === 'AI_UNAVAILABLE') return 'AI şu an yanıt veremedi. Formu elle doldurabilirsiniz.';
  return getApiErrorMessage(error, 'AI önerisi alınamadı. Formu elle doldurabilirsiniz.');
};

export const AI_WARNING_TEXT: Record<InteractionDraftWarning, string> = {
  NOTE_REDACTED: 'Nottaki kimlik/iletişim bilgileri AI’ye gönderilmeden önce maskelendi.',
  PROMISE_DATE_MISSING: 'Notta söz tarihi bulunamadı — tarihi siz girin.',
  PROMISE_DATE_INVALID: 'Söz tarihi anlaşılamadı — tarihi siz girin.',
  PROMISE_DATE_IN_PAST: 'AI’nin bulduğu söz tarihi geçmişte kaldı; boş bırakıldı.',
  PROMISE_DATE_TOO_FAR: 'AI’nin bulduğu söz tarihi izin verilen süreden ileride; boş bırakıldı.',
  PROMISE_AMOUNT_MISSING: 'Notta söz tutarı geçmiyor — tutarı siz girin.',
  PROMISE_AMOUNT_INVALID: 'Söz tutarı anlaşılamadı — tutarı siz girin.',
  PROMISE_EXCEEDS_BALANCE: 'Söz tutarı dosyanın açık bakiyesinden büyük — kontrol edin.',
  TASK_DATE_INVALID: 'Önerilen görev tarihi anlaşılamadı — tarihi siz seçin.',
  TASK_DATE_IN_PAST: 'Önerilen görev tarihi geçmişte kaldı — tarihi siz seçin.',
};

export const PROMISE_DATE_WARNINGS: readonly InteractionDraftWarning[] = ['PROMISE_DATE_MISSING', 'PROMISE_DATE_INVALID', 'PROMISE_DATE_IN_PAST', 'PROMISE_DATE_TOO_FAR'];
export const PROMISE_AMOUNT_WARNINGS: readonly InteractionDraftWarning[] = ['PROMISE_AMOUNT_MISSING', 'PROMISE_AMOUNT_INVALID', 'PROMISE_EXCEEDS_BALANCE'];
export const TASK_WARNINGS: readonly InteractionDraftWarning[] = ['TASK_DATE_INVALID', 'TASK_DATE_IN_PAST'];

// What the interaction form hands on to the promise and task forms, already
// in their <input> formats ("YYYY-MM-DD", "2500,50").
export type AiFollowUp = {
  promise: { amount: string; promisedAt: string } | null;
  task: { type: TaskTypeInput; dueDate: string; priority: TaskPriorityInput } | null;
  warnings: InteractionDraftWarning[];
};

// Kuruş string -> the promise form's amount input ("250050" -> "2500,50"),
// without a float. The form parses it back with parseMajorAmountToMinorUnits.
export const minorUnitsToAmountInput = (minor: string): string => {
  const v = BigInt(minor);
  return `${v / 100n},${(v % 100n).toString().padStart(2, '0')}`;
};

export const toFollowUp = (d: InteractionDraft): AiFollowUp => ({
  promise: d.promise
    ? {
        amount: d.promise.amount !== null ? minorUnitsToAmountInput(d.promise.amount) : '',
        promisedAt: d.promise.promisedAt ? localDateToDateInput(d.promise.promisedAt) : '',
      }
    : null,
  task: d.suggestedTask
    ? {
        type: d.suggestedTask.type,
        dueDate: d.suggestedTask.dueDate ? localDateToDateInput(d.suggestedTask.dueDate) : '',
        priority: d.suggestedTask.priority,
      }
    : null,
  warnings: d.warnings,
});

// The label hint on a field the AI filled, while it still holds that value.
export const AI_HINT = '· AI önerisi, kontrol edin';

export function AiFillButton({ pending, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { pending: boolean }) {
  return (
    <button
      type="button"
      {...rest}
      disabled={rest.disabled || pending}
      aria-busy={pending}
      className="inline-flex items-center justify-center gap-2 rounded-lg border border-violet-300 bg-violet-50 px-4 py-2 text-sm font-semibold text-violet-800 shadow-sm transition hover:bg-violet-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-300 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
    >
      {pending ? (
        <>
          <span className="h-4 w-4 animate-spin rounded-full border-2 border-violet-300 border-t-violet-700" aria-hidden="true" />
          AI düşünüyor…
        </>
      ) : (
        <>
          <SparkleIcon className="h-4 w-4" /> AI ile Doldur
        </>
      )}
    </button>
  );
}

// Amber, not red: a warning is a "look here", never a blocker.
export function AiWarnings({ warnings, title }: { warnings: readonly InteractionDraftWarning[]; title?: string }) {
  if (warnings.length === 0) return null;
  return (
    <div role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
      {title && <p className="mb-1 flex items-center gap-1.5 font-semibold"><SparkleIcon className="h-3.5 w-3.5" /> {title}</p>}
      <ul className="list-disc space-y-0.5 pl-4">
        {warnings.map((w) => (
          <li key={w}>{AI_WARNING_TEXT[w]}</li>
        ))}
      </ul>
    </div>
  );
}

export const pickWarnings = (all: readonly InteractionDraftWarning[] | undefined, which: readonly InteractionDraftWarning[]): InteractionDraftWarning[] =>
  (all ?? []).filter((w) => which.includes(w));
