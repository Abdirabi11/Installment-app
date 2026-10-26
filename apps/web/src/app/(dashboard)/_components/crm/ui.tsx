'use client';

import type { ButtonHTMLAttributes, ReactNode } from 'react';

import { InfoIcon } from './icons';

// Small shared pieces for the CRM screens — one visual language across the
// customer tabs, /tasks and /promises.

type Tone = 'slate' | 'amber' | 'blue' | 'emerald' | 'red' | 'orange' | 'violet' | 'gray';

const TONES: Record<Tone, string> = {
  slate: 'bg-slate-100 text-slate-700 ring-slate-500/20',
  gray: 'bg-gray-50 text-gray-500 ring-gray-400/20',
  amber: 'bg-amber-50 text-amber-800 ring-amber-600/25',
  blue: 'bg-blue-50 text-blue-700 ring-blue-600/25',
  emerald: 'bg-emerald-50 text-emerald-700 ring-emerald-600/25',
  red: 'bg-red-50 text-red-700 ring-red-600/25',
  orange: 'bg-orange-50 text-orange-700 ring-orange-600/25',
  violet: 'bg-violet-50 text-violet-700 ring-violet-600/25',
};

const DOTS: Record<Tone, string> = {
  slate: 'bg-slate-400',
  gray: 'bg-gray-300',
  amber: 'bg-amber-500',
  blue: 'bg-blue-500',
  emerald: 'bg-emerald-500',
  red: 'bg-red-500',
  orange: 'bg-orange-500',
  violet: 'bg-violet-500',
};

export function Badge({ tone, children, dot = false }: { tone: Tone; children: ReactNode; dot?: boolean }) {
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${TONES[tone]}`}>
      {dot && <span className={`h-1.5 w-1.5 rounded-full ${DOTS[tone]}`} aria-hidden="true" />}
      {children}
    </span>
  );
}
export type { Tone };

// The "why can't I change this?" notice — prominent, calm, not an error.
export function InfoAlert({ title, children, compact = false }: { title: string; children: ReactNode; compact?: boolean }) {
  return (
    <div role="note" className={`flex gap-3 rounded-xl border border-sky-200 bg-gradient-to-r from-sky-50 to-indigo-50 ${compact ? 'p-3' : 'p-4'}`}>
      <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-sky-100 text-sky-700">
        <InfoIcon className="h-4 w-4" />
      </span>
      <div className="text-sm">
        <p className="font-semibold text-sky-950">{title}</p>
        <div className="mt-0.5 leading-relaxed text-sky-900/80">{children}</div>
      </div>
    </div>
  );
}

// Hover/focus tooltip without a library: the trigger is focusable, the
// bubble is described-by for screen readers.
export function Tooltip({ id, label, children }: { id: string; label: ReactNode; children: ReactNode }) {
  return (
    <span className="group relative inline-flex">
      <span tabIndex={0} aria-describedby={id} className="inline-flex cursor-help rounded-full outline-none focus-visible:ring-2 focus-visible:ring-sky-400">
        {children}
      </span>
      <span
        id={id}
        role="tooltip"
        className="pointer-events-none absolute bottom-full left-1/2 z-30 mb-2 w-64 -translate-x-1/2 rounded-lg bg-slate-900 px-3 py-2 text-xs leading-relaxed text-white opacity-0 shadow-xl transition-opacity duration-150 group-focus-within:opacity-100 group-hover:opacity-100"
      >
        {label}
      </span>
    </span>
  );
}

const AVATAR_COLORS = ['bg-sky-600', 'bg-violet-600', 'bg-emerald-600', 'bg-amber-600', 'bg-rose-600', 'bg-indigo-600', 'bg-teal-600'];

export function Avatar({ name, size = 'sm' }: { name: string | null; size?: 'sm' | 'md' }) {
  const label = name ?? '?';
  const initials = label
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toLocaleUpperCase('tr-TR'))
    .join('');
  let hash = 0;
  for (const ch of label) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  const color = AVATAR_COLORS[hash % AVATAR_COLORS.length];
  return (
    <span
      title={label}
      className={`inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-white ${color} ${size === 'sm' ? 'h-6 w-6 text-[10px]' : 'h-8 w-8 text-xs'}`}
    >
      {initials || '?'}
    </span>
  );
}

// A labelled form field with its error, one layout for every CRM form.
export function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string | undefined; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-sm font-medium text-slate-800">
        {label} {hint && <span className="font-normal text-slate-400">{hint}</span>}
      </span>
      {children}
      {error && (
        <span role="alert" className="text-xs font-medium text-red-600">
          {error}
        </span>
      )}
    </div>
  );
}

export const inputCls = (invalid = false): string =>
  `w-full rounded-lg border bg-white px-3 py-2 text-sm text-slate-900 shadow-sm transition placeholder:text-slate-400 focus:outline-none focus:ring-2 ${
    invalid ? 'border-red-300 focus:border-red-400 focus:ring-red-100' : 'border-slate-300 focus:border-slate-500 focus:ring-slate-200'
  }`;

export function PrimaryButton({ children, pending, pendingLabel, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { pending?: boolean; pendingLabel?: string }) {
  return (
    <button
      {...rest}
      disabled={rest.disabled || pending}
      className={`inline-flex items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60 ${rest.className ?? ''}`}
    >
      {pending ? (pendingLabel ?? 'Kaydediliyor…') : children}
    </button>
  );
}

export function GhostButton({ children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      {...rest}
      className={`inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 shadow-sm transition hover:bg-slate-50 disabled:opacity-60 ${rest.className ?? ''}`}
    >
      {children}
    </button>
  );
}

// Pill-style single choice (channel, priority, quick dates). Selected =
// solid fill in the choice's own tone, so the pick is unmistakable at a glance;
// unselected toned chips carry a small tone dot as a hint.
const SELECTED: Record<Tone, string> = {
  slate: 'bg-slate-900 text-white',
  gray: 'bg-gray-500 text-white',
  amber: 'bg-amber-500 text-white',
  blue: 'bg-blue-600 text-white',
  emerald: 'bg-emerald-600 text-white',
  red: 'bg-red-600 text-white',
  orange: 'bg-orange-500 text-white',
  violet: 'bg-violet-600 text-white',
};

export function ChoiceChip({ selected, onClick, children, tone = 'slate' }: { selected: boolean; onClick: () => void; children: ReactNode; tone?: Tone }) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onClick}
      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-300 focus-visible:ring-offset-1 ${
        selected ? `border-transparent shadow-sm ${SELECTED[tone]}` : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50'
      }`}
    >
      {!selected && tone !== 'slate' && <span className={`h-1.5 w-1.5 rounded-full ${DOTS[tone]}`} aria-hidden="true" />}
      {children}
    </button>
  );
}
