import { ratioBps } from '@alacak-takip/domain';

import { formatBps, formatMinorUnitsWhole } from '@/lib/money-format';

// Chart primitives for the executive summary — plain Tailwind/CSS, no
// chart library. Every width is an exact bigint share (ratioBps), so a bar
// never disagrees with the amount printed next to it.

export type Segment = { key: string; label: string; amount: string; colorClass: string };

export const tl = (minor: string): string => formatMinorUnitsWhole(minor, 'TRY');

const pct = (bps: number | null): string => `${(bps ?? 0) / 100}%`;

export const shareBps = (part: string, whole: bigint): number | null => ratioBps(BigInt(part), whole);

// A single horizontal bar split into proportional coloured segments.
export function StackedBar({ segments, height = 'h-4', label }: { segments: Segment[]; height?: string; label: string }) {
  const total = segments.reduce((acc, s) => acc + BigInt(s.amount), 0n);
  const description = segments.map((s) => `${s.label}: ${tl(s.amount)} (${formatBps(shareBps(s.amount, total))})`).join(', ');
  return (
    <div role="img" aria-label={`${label} — ${description}`} className={`flex w-full overflow-hidden rounded-full bg-slate-100 ${height}`}>
      {total > 0n &&
        segments.map((s) => {
          const bps = shareBps(s.amount, total);
          return bps && bps > 0 ? <div key={s.key} className={`${s.colorClass} h-full transition-[width] duration-700 first:rounded-l-full last:rounded-r-full`} style={{ width: pct(bps) }} /> : null;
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
      {segments.map((s) => (
        <li key={s.key} className="flex items-start gap-2.5">
          <span aria-hidden className={`mt-1.5 size-3 shrink-0 rounded-full ${s.colorClass}`} />
          <div className="min-w-0">
            <p className={`text-sm ${muted}`}>{s.label}</p>
            <p className={`text-lg font-semibold tabular-nums ${strong}`}>{tl(s.amount)}</p>
            <p className={`text-sm tabular-nums ${muted}`}>{formatBps(shareBps(s.amount, total))}</p>
          </div>
        </li>
      ))}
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
export function Donut({ bps, fill, rest, centerLabel, centerSub, label }: { bps: number | null; fill: string; rest: string; centerLabel: string; centerSub: string; label: string }) {
  const deg = ((bps ?? 0) / 10_000) * 360;
  return (
    <div role="img" aria-label={label} className="relative size-40 shrink-0 rounded-full" style={{ background: bps === null ? '#e2e8f0' : `conic-gradient(${fill} 0deg ${deg}deg, ${rest} ${deg}deg 360deg)` }}>
      <div className="absolute inset-4 flex flex-col items-center justify-center rounded-full bg-white text-center shadow-inner">
        <span className="text-3xl font-bold tabular-nums text-slate-900">{centerLabel}</span>
        <span className="text-xs font-medium text-slate-500">{centerSub}</span>
      </div>
    </div>
  );
}

export function Card({ title, subtitle, children, className = '' }: { title: string; subtitle?: string; children: React.ReactNode; className?: string }) {
  return (
    <section className={`rounded-2xl border border-slate-200 bg-white p-6 shadow-sm ${className}`}>
      <header className="mb-5">
        <h2 className="text-lg font-semibold text-slate-900">{title}</h2>
        {subtitle && <p className="mt-0.5 text-sm text-slate-500">{subtitle}</p>}
      </header>
      {children}
    </section>
  );
}
