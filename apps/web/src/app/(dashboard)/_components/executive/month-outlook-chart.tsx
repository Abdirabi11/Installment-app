'use client';

import type { ExecutiveSummary } from '@alacak-takip/shared';
import Link from 'next/link';

import { CLICKABLE, Card, shareBps, tl } from './visuals';
import { collectionsHref, monthOutlookExpectedHref, monthOutlookMissedHref } from '@/lib/drilldown';








const MONTH_LONG = new Intl.DateTimeFormat('tr-TR', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const LONG_DATE = new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'long', timeZone: 'UTC' });

const monthName = (ym: string): string => {
  const [y = 1970, m = 1] = ym.split('-').map(Number);
  return MONTH_LONG.format(Date.UTC(y, m - 1, 1));
};
const dayName = (ymd: string): string => {
  const [y = 1970, m = 1, d = 1] = ymd.split('-').map(Number);
  return LONG_DATE.format(Date.UTC(y, m - 1, d));
};

type Bar = {
  key: string;
  label: string;
  hint: string;
  amount: string;
  barClass: string;
  valueClass: string;
  href?: string | undefined;
  linkHint: string; 
};

export function MonthOutlookChart({ s }: { s: ExecutiveSummary }) {
  const o = s.monthOutlook;
  const bars: Bar[] = [
    {
      key: 'collected',
      label: 'Bu Ay Tahsil Edilen',
      hint: `1–${dayName(s.asOf)} arası tahsilat`,
      amount: o.collectedThisMonth,
      barClass: 'bg-emerald-500',
      valueClass: 'text-emerald-700',
      
      href: collectionsHref({ dateFrom: `${o.month}-01`, dateTo: s.asOf }),
      linkHint: 'tahsilatları aç',
    },
    {
      key: 'missed',
      label: 'Bu Ay Geciken',
      hint: 'Vadesi bu ay geçmiş, ödenmemiş',
      amount: o.missedThisMonth,
      barClass: 'bg-rose-500',
      valueClass: 'text-rose-600',
      
      
      href: monthOutlookMissedHref(o.month, s.asOf),
      linkHint: 'geciken dosyaları aç',
    },
    {
      key: 'expected',
      label: 'Gelecek Ay Beklenen',
      hint: `${monthName(o.nextMonth)} vadeli taksitler`,
      amount: o.expectedNextMonth,
      barClass: 'bg-sky-500',
      valueClass: 'text-sky-700',
      
      href: monthOutlookExpectedHref(o.nextMonth),
      linkHint: 'gelecek ay vadeli dosyaları aç',
    },
  ];
  const max = bars.reduce((m, b) => (BigInt(b.amount) > m ? BigInt(b.amount) : m), 0n);
  const description = bars.map((b) => `${b.label}: ${tl(b.amount)}`).join(', ');

  return (
    <Card title="Aylık Nakit Görünümü" subtitle={`${monthName(o.month)} · ${dayName(s.asOf)} itibarıyla`}>
      <div role="group" aria-label={`Aylık nakit görünümü — ${description}`} className="grid grid-cols-3 gap-3 sm:gap-6">
        {bars.map((b) => {
          const bps = max > 0n ? (shareBps(b.amount, max) ?? 0) : 0;
          const hasAmount = BigInt(b.amount) > 0n;
          const column = (
            <>
              <span className={`text-center text-sm font-semibold tabular-nums sm:text-lg ${b.valueClass}`}>{tl(b.amount)}</span>
              <div className="flex h-48 w-full items-end justify-center border-b border-slate-200 sm:h-56">
                <div
                  title={`${b.label}: ${tl(b.amount)}`}
                  className={`w-full max-w-24 rounded-t-lg transition-[height,filter] duration-700 ${b.barClass} ${b.href ? 'group-hover:brightness-110' : ''}`}
                  
                  style={{ height: `${Math.max(bps / 100, hasAmount ? 2 : 0)}%` }}
                />
              </div>
              <span className="mt-1 text-center text-xs font-medium text-slate-700 sm:text-sm">{b.label}</span>
              <span className="text-center text-[11px] leading-snug text-slate-500 sm:text-xs">{b.hint}</span>
            </>
          );
          return b.href ? (
            <Link
              key={b.key}
              href={b.href}
              aria-label={`${b.label}: ${tl(b.amount)} — ${b.linkHint}`}
              className={`group -m-1.5 flex flex-col items-center gap-2 rounded-xl p-1.5 hover:bg-slate-50 ${CLICKABLE}`}
            >
              {column}
            </Link>
          ) : (
            <div key={b.key} className="flex flex-col items-center gap-2">
              {column}
            </div>
          );
        })}
      </div>
      <p className="mt-5 text-xs text-slate-500">
        Devreden bakiyeler, devredildikleri taksitin vadesine göre sayılır. Bugün vadesi gelenler henüz geciken sayılmaz.
      </p>
    </Card>
  );
}
