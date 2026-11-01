import { ratioBps } from '@alacak-takip/domain';
import { RECEIVABLE_TYPE_LABELS, type ReceivableTypeInput } from '@alacak-takip/shared';
import Link from 'next/link';
import type { MouseEvent } from 'react';

import { formatBps, formatCount, formatMinorUnitsWhole } from '@/lib/money-format';
import { RECEIVABLE_TYPE_COLORS, RECEIVABLE_TYPES, TOTAL_SERIES } from '@/lib/receivable-type-colors';

// Chart primitives for the executive summary — plain Tailwind/CSS, no
// chart library. Every width is an exact bigint share (ratioBps), so a bar
// never disagrees with the amount printed next to it.

// href: where clicking this segment goes (the list of what it counts);
// count: how many files / items it covers, for the tooltip.
export type Segment = { key: string; label: string; amount: string; colorClass: string; href?: string; count?: number };

// The hover text of a chart part: amount, share of the whole, and the count
// when the figure has one.
export const tipText = (label: string, amount: string, whole: bigint, count?: number): string =>
  `${label}: ${tl(amount)} · ${formatBps(shareBps(amount, whole))} / toplam${count !== undefined ? ` · ${formatCount(count)} dosya` : ''}`;

// Shared look for every clickable chart part: pointer, a hover cue and a
// visible keyboard focus ring.
export const CLICKABLE = 'cursor-pointer transition hover:brightness-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500';

export const tl = (minor: string): string => formatMinorUnitsWhole(minor, 'TRY');

const pct = (bps: number | null): string => `${(bps ?? 0) / 100}%`;

export const shareBps = (part: string, whole: bigint): number | null => ratioBps(BigInt(part), whole);

// A single horizontal bar split into proportional coloured segments.
export function StackedBar({ segments, height = 'h-4', label }: { segments: Segment[]; height?: string; label: string }) {
  const total = segments.reduce((acc, s) => acc + BigInt(s.amount), 0n);
  const description = segments.map((s) => `${s.label}: ${tl(s.amount)} (${formatBps(shareBps(s.amount, total))})`).join(', ');
  const interactive = segments.some((s) => s.href !== undefined);
  return (
    // Links inside role="img" would be hidden from screen readers; a bar
    // with clickable segments is a group of labelled links instead.
    <div role={interactive ? 'group' : 'img'} aria-label={`${label} — ${description}`} className={`flex w-full overflow-hidden rounded-full bg-slate-100 ${height}`}>
      {total > 0n &&
        segments.map((s) => {
          const bps = shareBps(s.amount, total);
          if (!bps || bps <= 0) return null;
          const cls = `${s.colorClass} h-full transition-[width] duration-700 first:rounded-l-full last:rounded-r-full`;
          const tip = tipText(s.label, s.amount, total, s.count);
          return s.href ? (
            <Link key={s.key} href={s.href} title={`${tip} — listeyi aç`} aria-label={`${tip}, listeyi aç`} className={`${cls} ${CLICKABLE}`} style={{ width: pct(bps) }} />
          ) : (
            <div key={s.key} title={tip} className={cls} style={{ width: pct(bps) }} />
          );
        })}
    </div>
  );
}

// Legend rows under a stacked bar: colour dot, label, amount, share.
export function SegmentLegend({ segments, tone = 'light' }: { segments: Segment[]; tone?: 'light' | 'dark' }) {
  const total = segments.reduce((acc, s) => acc + BigInt(s.amount), 0n);
  const muted = tone === 'dark' ? 'text-slate-300' : 'text-slate-500';
  const strong = tone === 'dark' ? 'text-white' : 'text-slate-900';
  return (
    <ul className="grid gap-3 sm:grid-cols-3">
      {segments.map((s) => {
        const body = (
          <>
            <span aria-hidden className={`mt-1.5 size-3 shrink-0 rounded-full ${s.colorClass}`} />
            <div className="min-w-0">
              <p className={`text-sm ${muted}`}>{s.label}</p>
              <p className={`text-lg font-semibold tabular-nums ${strong}`}>{tl(s.amount)}</p>
              <p className={`text-sm tabular-nums ${muted}`}>{formatBps(shareBps(s.amount, total))}</p>
            </div>
          </>
        );
        const hover = tone === 'dark' ? 'hover:bg-white/10' : 'hover:bg-slate-50';
        return (
          <li key={s.key}>
            {s.href ? (
              <Link href={s.href} className={`-m-2 flex items-start gap-2.5 rounded-xl p-2 ${hover} ${CLICKABLE}`}>
                {body}
              </Link>
            ) : (
              <div className="flex items-start gap-2.5">{body}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

// A labelled 0–100% progress bar.
export function ProgressBar({ bps, colorClass, label, size = 'h-2.5' }: { bps: number | null; colorClass: string; label: string; size?: string }) {
  const clamped = bps === null ? 0 : Math.min(bps, 10_000);
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={bps === null ? undefined : clamped / 100}
      aria-valuetext={formatBps(bps)}
      className={`w-full overflow-hidden rounded-full bg-slate-100 ${size}`}
    >
      <div className={`h-full rounded-full ${colorClass} transition-[width] duration-700`} style={{ width: pct(clamped) }} />
    </div>
  );
}

// Two-part ring (conic-gradient) with the headline share in the middle.
// onPick: a click on the ring reports which part it hit, from the click's
// angle (clockwise from the top, the way the gradient is drawn); clicks on
// the white centre are ignored. The legend beside it carries the same
// links for the keyboard.
export function Donut({
  bps,
  fill,
  rest,
  centerLabel,
  centerSub,
  label,
  onPick,
}: {
  bps: number | null;
  fill: string;
  rest: string;
  centerLabel: string;
  centerSub: string;
  label: string;
  onPick?: (part: 'fill' | 'rest') => void;
}) {
  const deg = ((bps ?? 0) / 10_000) * 360;
  const pick = (e: MouseEvent<HTMLDivElement>): void => {
    if (!onPick || bps === null) return;
    const r = e.currentTarget.getBoundingClientRect();
    const dx = e.clientX - (r.left + r.width / 2);
    const dy = e.clientY - (r.top + r.height / 2);
    if (Math.hypot(dx, dy) < r.width / 2 - 16) return; // the white centre (inset-4)
    const angle = (Math.atan2(dx, -dy) * 180) / Math.PI;
    onPick((angle + 360) % 360 < deg ? 'fill' : 'rest');
  };
  return (
    <div
      role="img"
      aria-label={label}
      onClick={pick}
      title={onPick ? 'Bir dilime tıklayın: ilgili dosyalar açılır' : undefined}
      className={`relative size-40 shrink-0 rounded-full ${onPick ? 'cursor-pointer' : ''}`}
      style={{ background: bps === null ? '#e2e8f0' : `conic-gradient(${fill} 0deg ${deg}deg, ${rest} ${deg}deg 360deg)` }}
    >
      <div className="absolute inset-4 flex cursor-default flex-col items-center justify-center rounded-full bg-white text-center shadow-inner">
        <span className="text-3xl font-bold tabular-nums text-slate-900">{centerLabel}</span>
        <span className="text-xs font-medium text-slate-500">{centerSub}</span>
      </div>
    </div>
  );
}

// `action` sits on the subtitle line, e.g. a reset button for a selection.
export function Card({
  title,
  subtitle,
  action,
  children,
  className = '',
}: {
  title: string;
  subtitle?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={`rounded-2xl border border-slate-200 bg-white p-6 shadow-sm ${className}`}>
      <header className="mb-5">
        <h2 className="text-lg font-semibold text-slate-900">{title}</h2>
        {(subtitle || action) && (
          <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1">
            {subtitle && <p className="text-sm text-slate-500">{subtitle}</p>}
            {action}
          </div>
        )}
      </header>
      {children}
    </section>
  );
}

// ══════════ Karşılaştır (§4: Tedavi and Ortodonti side by side) ══════════

// Always visible in a comparison: which colour is which type (and the
// Toplam line when it is drawn).
export function TypeLegend({ withTotal = false, tone = 'light' }: { withTotal?: boolean; tone?: 'light' | 'dark' }) {
  const text = tone === 'dark' ? 'text-slate-200' : 'text-slate-600';
  return (
    <ul aria-label="Gösterim" className={`flex flex-wrap items-center gap-x-4 gap-y-1 text-xs ${text}`}>
      {RECEIVABLE_TYPES.map((t) => (
        <li key={t} className="flex items-center gap-1.5">
          <span aria-hidden className={`size-2.5 rounded-sm ${RECEIVABLE_TYPE_COLORS[t].bar}`} />
          {RECEIVABLE_TYPE_LABELS[t]}
        </li>
      ))}
      {withTotal && (
        <li className="flex items-center gap-1.5">
          <span aria-hidden className={`h-0.5 w-4 ${tone === 'dark' ? 'bg-white' : TOTAL_SERIES.dot}`} />
          {TOTAL_SERIES.label}
        </li>
      )}
    </ul>
  );
}

export type TypeValue = { amount: string; href?: string | undefined; count?: number | undefined };
export type Group = {
  key: string;
  label: string;
  // Tedavi and Ortodonti for this group.
  values: Record<ReceivableTypeInput, TypeValue>;
  // Highlighted group (e.g. the current month).
  active?: boolean;
};

// One cluster of bars per group, one bar per type, on a common scale; an
// optional Toplam line through the groups' totals. Each bar is a link to
// the list it counts (type pre-applied) and carries its tooltip: amount,
// share of the group's total, count. Fits a phone: bars shrink, never
// scroll.
export function GroupedBars({
  groups,
  showTotal = false,
  height = 'h-44',
  label,
}: {
  groups: Group[];
  showTotal?: boolean;
  height?: string;
  label: string;
}) {
  const totals = groups.map((g) => RECEIVABLE_TYPES.reduce((s, t) => s + BigInt(g.values[t].amount), 0n));
  const max = groups.reduce((m, g, i) => {
    const groupMax = RECEIVABLE_TYPES.reduce((x, t) => (BigInt(g.values[t].amount) > x ? BigInt(g.values[t].amount) : x), 0n);
    const withTotal = showTotal && (totals[i] ?? 0n) > groupMax ? (totals[i] ?? 0n) : groupMax;
    return withTotal > m ? withTotal : m;
  }, 0n);
  const heightOf = (amount: bigint): number => (max > 0n ? (shareBps(amount.toString(), max) ?? 0) / 100 : 0);
  const description = groups
    .map((g, i) => `${g.label}: ${RECEIVABLE_TYPES.map((t) => `${RECEIVABLE_TYPE_LABELS[t]} ${tl(g.values[t].amount)}`).join(', ')}, toplam ${tl((totals[i] ?? 0n).toString())}`)
    .join('; ');
  const n = groups.length;
  return (
    <div role="group" aria-label={`${label} — ${description}`} className="relative">
      <div className={`flex items-end gap-1.5 sm:gap-3 ${height}`}>
        {groups.map((g, gi) => {
          const total = totals[gi] ?? 0n;
          return (
            <div key={g.key} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1">
              <div className="flex h-full w-full items-end justify-center gap-0.5 sm:gap-1">
                {RECEIVABLE_TYPES.map((t) => {
                  const v = g.values[t];
                  const amount = BigInt(v.amount);
                  const tip = tipText(`${RECEIVABLE_TYPE_LABELS[t]} · ${g.label}`, v.amount, total, v.count);
                  const style = { height: `${Math.max(heightOf(amount), amount > 0n ? 2 : 0)}%` };
                  const cls = `w-full max-w-8 rounded-t-md ${RECEIVABLE_TYPE_COLORS[t].bar} transition-[height] duration-700 ${g.active === false ? 'opacity-60' : ''}`;
                  return v.href ? (
                    <Link key={t} href={v.href} title={`${tip} — listeyi aç`} aria-label={`${tip}, listeyi aç`} className={`${cls} ${CLICKABLE}`} style={style} />
                  ) : (
                    <div key={t} title={tip} className={cls} style={style} />
                  );
                })}
              </div>
              <span className={`w-full truncate text-center text-[11px] sm:text-xs ${g.active ? 'font-semibold text-slate-900' : 'text-slate-500'}`}>{g.label}</span>
            </div>
          );
        })}
      </div>
      {showTotal && max > 0n && (
        // The Toplam line over the bar area (labels excluded: bottom 1.25rem).
        <svg aria-hidden className="pointer-events-none absolute inset-x-0 top-0" style={{ height: 'calc(100% - 1.25rem)', width: '100%' }} viewBox="0 0 100 100" preserveAspectRatio="none">
          <polyline
            fill="none"
            stroke={TOTAL_SERIES.hex}
            strokeWidth="2"
            strokeDasharray="4 3"
            vectorEffect="non-scaling-stroke"
            points={totals.map((t, i) => `${((i + 0.5) / n) * 100},${100 - heightOf(t)}`).join(' ')}
          />
        </svg>
      )}
    </div>
  );
}
