'use client';

import { RECEIVABLE_TYPE_LABELS, type ExecutiveOverdueBucket, type ExecutiveSummary, type ReceivableTypeInput } from '@alacak-takip/shared';
import Link from 'next/link';
import { useState } from 'react';

import { CLICKABLE, Card, GroupedBars, StackedBar, TypeLegend, shareBps, tl, type Group, type Segment } from './visuals';
import { collectionsHref, filesHref, monthOutlookExpectedHref, monthOutlookMissedHref, monthRange } from '@/lib/drilldown';
import { formatBps, formatCount } from '@/lib/money-format';
import { RECEIVABLE_TYPE_COLORS, RECEIVABLE_TYPES } from '@/lib/receivable-type-colors';

// "Karşılaştır" (§4, client decision): every chart with Tedavi and
// Ortodonti side by side, from the summary's byType (same snapshot as the
// totals, so the two always add up to the combined view). Bars are grouped
// by type; time charts have one series per type and an optional Toplam
// line; every bar still opens its list, the type pre-applied.

const parseYmd = (ymd: string): number => {
  const [y = 1970, m = 1, d = 1] = ymd.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
};
const MONTH = new Intl.DateTimeFormat('tr-TR', { month: 'short', timeZone: 'UTC' });
const MONTH_LONG = new Intl.DateTimeFormat('tr-TR', { month: 'long', year: 'numeric', timeZone: 'UTC' });

const both = (f: (t: ReceivableTypeInput) => { amount: string; href?: string | undefined; count?: number | undefined }): Group['values'] => ({
  TEDAVI: f('TEDAVI'),
  ORTODONTI: f('ORTODONTI'),
});

// ── Portfolio: one bar per type (collected / not yet due / overdue) ───────
export function ComparePortfolio({ s }: { s: ExecutiveSummary }) {
  return (
    <section className="overflow-hidden rounded-2xl bg-gradient-to-br from-slate-900 via-slate-900 to-slate-800 p-6 text-white shadow-lg sm:p-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-sm font-medium uppercase tracking-wider text-slate-400">Tedavi / Ortodonti Karşılaştırması</p>
          <p className="mt-1 text-base text-slate-300">Aktif alacak portföyü (toplam {tl(s.total.totalDebt)})</p>
        </div>
        <TypeLegend tone="dark" />
      </div>
      <ul className="mt-6 grid gap-6 md:grid-cols-2">
        {RECEIVABLE_TYPES.map((type) => {
          const t = s.byType[type].total;
          const segments: Segment[] = [
            { key: 'settled', label: 'Tahsil edilen', amount: t.settled, colorClass: 'bg-emerald-400', href: collectionsHref({ type }) },
            { key: 'notYetDue', label: 'Vadesi gelmemiş', amount: t.notYetDue, colorClass: 'bg-sky-300', href: filesHref({ health: 'ON_TIME', type }) },
            { key: 'overdue', label: 'Gecikmede', amount: t.overdue, colorClass: 'bg-rose-500', href: filesHref({ health: 'OVERDUE', type }), count: t.overdueFileCount },
          ];
          return (
            <li key={type} className="rounded-2xl bg-white/5 p-5 ring-1 ring-white/10">
              <Link href={filesHref({ type })} className={`-m-1 block rounded-lg p-1 hover:bg-white/5 ${CLICKABLE}`}>
                <p className="flex items-center gap-2 text-sm text-slate-300">
                  <span aria-hidden className={`size-2.5 rounded-full ${RECEIVABLE_TYPE_COLORS[type].dot}`} />
                  {RECEIVABLE_TYPE_LABELS[type]} · {formatCount(t.activeFileCount)} aktif dosya
                </p>
                <p className="mt-1 text-3xl font-bold tabular-nums">{tl(t.totalDebt)}</p>
                <p className="text-sm text-slate-400">
                  Tahsil edilen <span className="font-semibold text-emerald-400">{formatBps(t.settledBps)}</span> · toplam portföyün{' '}
                  {formatBps(shareBps(t.totalDebt, BigInt(s.total.totalDebt)))}
                </p>
              </Link>
              <div className="mt-4">
                <StackedBar segments={segments} height="h-4" label={`${RECEIVABLE_TYPE_LABELS[type]} portföyünün dağılımı`} />
              </div>
              <ul className="mt-3 grid grid-cols-3 gap-2 text-xs">
                {segments.map((seg) => (
                  <li key={seg.key}>
                    <Link href={seg.href ?? '#'} className={`-m-1 block rounded-md p-1 hover:bg-white/10 ${CLICKABLE}`}>
                      <span className="flex items-center gap-1 text-slate-400">
                        <span aria-hidden className={`size-2 rounded-full ${seg.colorClass}`} />
                        {seg.label}
                      </span>
                      <span className="block font-semibold tabular-nums text-white">{tl(seg.amount)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

// ── Month outlook: three metrics, a bar per type in each ──────────────────
export function CompareMonthOutlook({ s }: { s: ExecutiveSummary }) {
  const o = s.monthOutlook;
  const groups: Group[] = [
    {
      key: 'collected',
      label: 'Bu Ay Tahsil Edilen',
      values: both((t) => ({ amount: s.byType[t].monthOutlook.collectedThisMonth, href: collectionsHref({ dateFrom: `${o.month}-01`, dateTo: s.asOf, type: t }) })),
    },
    {
      key: 'missed',
      label: 'Bu Ay Geciken',
      values: both((t) => ({ amount: s.byType[t].monthOutlook.missedThisMonth, href: monthOutlookMissedHref(o.month, s.asOf, t) })),
    },
    {
      key: 'expected',
      label: 'Gelecek Ay Beklenen',
      values: both((t) => ({ amount: s.byType[t].monthOutlook.expectedNextMonth, href: monthOutlookExpectedHref(o.nextMonth, t) })),
    },
  ];
  return (
    <Card title="Aylık Nakit Görünümü" subtitle={`${MONTH_LONG.format(parseYmd(`${o.month}-01`))} · Tedavi / Ortodonti`} action={<TypeLegend />}>
      <GroupedBars groups={groups} height="h-56" label="Aylık nakit görünümü, alacak türüne göre" />
      <ul className="mt-4 grid grid-cols-3 gap-2 text-xs sm:text-sm">
        {groups.map((g) => (
          <li key={g.key} className="text-center">
            {RECEIVABLE_TYPES.map((t) => (
              <p key={t} className={`tabular-nums ${RECEIVABLE_TYPE_COLORS[t].text}`}>
                {tl(g.values[t].amount)}
              </p>
            ))}
          </li>
        ))}
      </ul>
    </Card>
  );
}

// ── Cash flow: period figures per type, 6-month trend (2 series + Toplam),
// expected collections grouped by type ─────────────────────────────────
export function CompareCashFlow({ s }: { s: ExecutiveSummary }) {
  const [showTotal, setShowTotal] = useState(true);
  const last = s.monthlyCollections.at(-1)?.month;
  const trend: Group[] = s.monthlyCollections.map((m, i) => ({
    key: m.month,
    label: MONTH.format(parseYmd(`${m.month}-01`)),
    active: m.month === last,
    values: both((t) => ({ amount: s.byType[t].monthlyCollections[i]?.amount ?? '0', href: collectionsHref({ ...monthRange(m.month), type: t }) })),
  }));
  const upcoming: Group[] = (
    [
      ['due0To30', '0–30 gün'],
      ['due31To60', '31–60 gün'],
      ['due61To90', '61–90 gün'],
      ['due90Plus', '90+ gün'],
    ] as const
  ).map(([key, label]) => ({ key, label, values: both((t) => ({ amount: s.byType[t].upcoming[key], href: filesHref({ health: 'ON_TIME', type: t }) })) }));

  return (
    <Card
      title="Nakit Akışı"
      subtitle="Tedavi / Ortodonti"
      action={
        <label className="flex items-center gap-1.5 text-xs text-slate-600">
          <input type="checkbox" checked={showTotal} onChange={(e) => setShowTotal(e.target.checked)} />
          Toplam çizgisi
        </label>
      }
    >
      <ul className="grid gap-3 sm:grid-cols-2">
        {RECEIVABLE_TYPES.map((t) => {
          const f = s.byType[t].total;
          return (
            <li key={t}>
              <Link href={collectionsHref({ dateFrom: s.dateFrom, dateTo: s.dateTo, type: t })} className={`-m-1 block rounded-xl p-2 hover:bg-slate-50 ${CLICKABLE}`}>
                <p className="flex items-center gap-2 text-sm text-slate-500">
                  <span aria-hidden className={`size-2.5 rounded-full ${RECEIVABLE_TYPE_COLORS[t].dot}`} />
                  {RECEIVABLE_TYPE_LABELS[t]} — dönem tahsilatı
                </p>
                <p className="text-2xl font-bold tabular-nums text-slate-900">{tl(f.collectedInPeriod)}</p>
                <p className="text-xs tabular-nums text-slate-500">
                  Tahsilat oranı <span className="font-semibold text-emerald-700">{formatBps(f.periodCollectionBps)}</span> · vadesi gelen {tl(f.dueInPeriod)}
                </p>
              </Link>
            </li>
          );
        })}
      </ul>
      <div className="mt-6 flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-medium text-slate-700">Son 6 ayın tahsilatı</h3>
        <TypeLegend withTotal={showTotal} />
      </div>
      <div className="mt-3">
        <GroupedBars groups={trend} showTotal={showTotal} label="Aylık tahsilat, alacak türüne göre" />
      </div>
      <h3 className="mt-6 text-sm font-medium text-slate-700">Beklenen tahsilat</h3>
      <div className="mt-3">
        <GroupedBars groups={upcoming} height="h-32" label="Beklenen tahsilat, alacak türüne göre" />
      </div>
    </Card>
  );
}

// ── Risk: on time vs overdue per type, and how late, grouped ─────────────
const BUCKETS: { key: ExecutiveOverdueBucket; label: string }[] = [
  { key: 'EARLY', label: '1–7 gün' },
  { key: 'FOLLOW_UP', label: '8–30' },
  { key: 'SERIOUS', label: '31–60' },
  { key: 'CRITICAL', label: '61–90' },
  { key: 'LEGAL_CANDIDATE', label: '90+' },
];

export function CompareRisk({ s }: { s: ExecutiveSummary }) {
  const aging: Group[] = BUCKETS.map((b) => ({
    key: b.key,
    label: b.label,
    values: both((t) => ({ amount: s.byType[t].total.overdueByBucket[b.key], href: filesHref({ agingBucket: b.key, type: t }) })),
  }));
  return (
    <Card title="Risk Özeti" subtitle="Açık bakiyenin zamanında / gecikmede olan kısmı, alacak türüne göre" action={<TypeLegend />}>
      <ul className="grid gap-4">
        {RECEIVABLE_TYPES.map((t) => {
          const f = s.byType[t].total;
          const segments: Segment[] = [
            { key: 'onTime', label: 'Zamanında', amount: f.notYetDue, colorClass: 'bg-emerald-500', href: filesHref({ health: 'ON_TIME', type: t }) },
            { key: 'overdue', label: 'Gecikmede', amount: f.overdue, colorClass: 'bg-rose-500', href: filesHref({ health: 'OVERDUE', type: t }), count: f.overdueFileCount },
          ];
          return (
            <li key={t}>
              <div className="flex items-baseline justify-between gap-2 text-sm">
                <span className="flex items-center gap-2 font-medium text-slate-700">
                  <span aria-hidden className={`size-2.5 rounded-full ${RECEIVABLE_TYPE_COLORS[t].dot}`} />
                  {RECEIVABLE_TYPE_LABELS[t]}
                </span>
                <Link href={filesHref({ health: 'OVERDUE', type: t })} className={`tabular-nums text-rose-600 underline-offset-2 hover:underline ${CLICKABLE}`}>
                  {tl(f.overdue)} gecikmede · {formatCount(f.overdueFileCount)} / {formatCount(f.activeFileCount)} dosya ({formatBps(f.overdueShareBps)})
                </Link>
              </div>
              <div className="mt-2">
                <StackedBar segments={segments} height="h-3" label={`${RECEIVABLE_TYPE_LABELS[t]}: zamanında ve gecikmede olan açık bakiye`} />
              </div>
            </li>
          );
        })}
      </ul>
      <h3 className="mt-6 text-sm font-medium text-slate-700">Gecikmenin süresi (gün)</h3>
      <div className="mt-3">
        <GroupedBars groups={aging} height="h-36" label="Gecikmiş tutar, gecikme süresi ve alacak türüne göre" />
      </div>
    </Card>
  );
}
