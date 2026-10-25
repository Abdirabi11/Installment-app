import { ratioBps } from '@alacak-takip/domain';
import Link from 'next/link';
import type { MouseEvent } from 'react';

import { formatBps, formatMinorUnitsWhole } from '@/lib/money-format';






export type Segment = { key: string; label: string; amount: string; colorClass: string; href?: string };



export const CLICKABLE = 'cursor-pointer transition hover:brightness-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500';

export const tl = (minor: string): string => formatMinorUnitsWhole(minor, 'TRY');

const pct = (bps: number | null): string => `${(bps ?? 0) / 100}%`;

export const shareBps = (part: string, whole: bigint): number | null => ratioBps(BigInt(part), whole);


export function StackedBar({ segments, height = 'h-4', label }: { segments: Segment[]; height?: string; label: string }) {
  const total = segments.reduce((acc, s) => acc + BigInt(s.amount), 0n);
  const description = segments.map((s) => `${s.label}: ${tl(s.amount)} (${formatBps(shareBps(s.amount, total))})`).join(', ');
  const interactive = segments.some((s) => s.href !== undefined);
  return (
    
    
    <div role={interactive ? 'group' : 'img'} aria-label={`${label} — ${description}`} className={`flex w-full overflow-hidden rounded-full bg-slate-100 ${height}`}>
      {total > 0n &&
        segments.map((s) => {
          const bps = shareBps(s.amount, total);
          if (!bps || bps <= 0) return null;
          const cls = `${s.colorClass} h-full transition-[width] duration-700 first:rounded-l-full last:rounded-r-full`;
          return s.href ? (
            <Link key={s.key} href={s.href} title={`${s.label}: ${tl(s.amount)} — listeyi aç`} aria-label={`${s.label}: ${tl(s.amount)}, listeyi aç`} className={`${cls} ${CLICKABLE}`} style={{ width: pct(bps) }} />
          ) : (
            <div key={s.key} className={cls} style={{ width: pct(bps) }} />
          );
        })}
    </div>
  );
}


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
    if (Math.hypot(dx, dy) < r.width / 2 - 16) return; 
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
