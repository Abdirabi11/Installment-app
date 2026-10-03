'use client';

import type { ExecutiveBranchFigures, ExecutiveDailyCollections, ExecutiveOverdueBucket, ExecutiveSummary as Summary } from '@alacak-takip/shared';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';

import { CLICKABLE, Card, Donut, ProgressBar, SegmentLegend, StackedBar, shareBps, tl, type Segment } from './visuals';
import { collectionsHref, filesHref } from '@/lib/drilldown';
import { getApiErrorMessage } from '@/lib/errors';
import { useExecutiveDailyCollections, useExecutiveSummary } from '@/lib/executive-api';
import { formatBps, formatCount } from '@/lib/money-format';

// The owner / general-manager view: the whole business at a glance —
// how much of the debt is in, what is coming, what is late, which branch
// is doing best. Big type, few words, every figure also drawn.

const parseYmd = (ymd: string): number => {
  const [y = 1970, m = 1, d = 1] = ymd.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
};
const LONG_DATE = new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const SHORT_DATE = new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const MONTH = new Intl.DateTimeFormat('tr-TR', { month: 'short', timeZone: 'UTC' });
const MONTH_LONG = new Intl.DateTimeFormat('tr-TR', { month: 'long', year: 'numeric', timeZone: 'UTC' });

const BUCKETS: { key: ExecutiveOverdueBucket; label: string; colorClass: string }[] = [
  { key: 'EARLY', label: '1–7 gün', colorClass: 'bg-amber-300' },
  { key: 'FOLLOW_UP', label: '8–30 gün', colorClass: 'bg-amber-500' },
  { key: 'SERIOUS', label: '31–60 gün', colorClass: 'bg-orange-500' },
  { key: 'CRITICAL', label: '61–90 gün', colorClass: 'bg-red-500' },
  { key: 'LEGAL_CANDIDATE', label: '90+ gün (hukuki takip adayı)', colorClass: 'bg-rose-800' },
];

export function ExecutiveSummary({ dateFrom, dateTo }: { dateFrom?: string | undefined; dateTo?: string | undefined }) {
  const query = useExecutiveSummary({ dateFrom, dateTo }, true);

  if (query.isPending) {
    return (
      <div aria-busy className="grid gap-6">
        <div className="h-64 animate-pulse rounded-2xl bg-slate-200" />
        <div className="grid gap-6 lg:grid-cols-2">
          <div className="h-96 animate-pulse rounded-2xl bg-slate-100" />
          <div className="h-96 animate-pulse rounded-2xl bg-slate-100" />
        </div>
      </div>
    );
  }
  if (query.isError) {
    return (
      <p role="alert" className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
        {getApiErrorMessage(query.error, 'Yönetici özeti yüklenemedi.')}
      </p>
    );
  }

  const s = query.data;
  return (
    <div className="grid gap-6">
      <PortfolioHero s={s} />
      <div className="grid gap-6 lg:grid-cols-2">
        <CashFlowCard s={s} />
        <RiskCard s={s} />
      </div>
      <BranchComparison s={s} />
    </div>
  );
}

// ── 1. Portfolio: total debt vs collected ─────────────────────────────────
function PortfolioHero({ s }: { s: Summary }) {
  const t = s.total;
  const segments: Segment[] = [
    { key: 'settled', label: 'Tahsil edilen', amount: t.settled, colorClass: 'bg-emerald-400', href: collectionsHref({}) },
    { key: 'notYetDue', label: 'Vadesi gelmemiş', amount: t.notYetDue, colorClass: 'bg-sky-400', href: filesHref({ health: 'ON_TIME' }) },
    { key: 'overdue', label: 'Gecikmede', amount: t.overdue, colorClass: 'bg-rose-500', href: filesHref({ health: 'OVERDUE' }) },
  ];
  return (
    <section className="overflow-hidden rounded-2xl bg-gradient-to-br from-slate-900 via-slate-900 to-slate-800 p-6 text-white shadow-lg sm:p-8">
      <div className="flex flex-wrap items-start justify-between gap-6">
        <div>
          <p className="text-sm font-medium uppercase tracking-wider text-slate-400">Yönetici Özeti</p>
          <p className="mt-1 text-sm text-slate-400">{LONG_DATE.format(parseYmd(s.asOf))} itibarıyla</p>
          <p className="mt-6 text-base text-slate-300">Aktif alacak portföyü</p>
          <p className="mt-1 text-4xl font-bold tracking-tight tabular-nums sm:text-5xl">{tl(t.totalDebt)}</p>
          <p className="mt-2 text-sm text-slate-400">{formatCount(t.activeFileCount)} aktif dosya</p>
        </div>
        <div className="rounded-2xl bg-white/5 px-6 py-5 text-right ring-1 ring-white/10">
          <p className="text-sm text-slate-300">Borcun tahsil edilen kısmı</p>
          <p className="mt-1 text-5xl font-bold tabular-nums text-emerald-400">{formatBps(t.settledBps)}</p>
        </div>
      </div>
      <div className="mt-8">
        <StackedBar segments={segments} height="h-5" label="Aktif alacak portföyünün dağılımı" />
      </div>
      <div className="mt-6">
        <SegmentLegend segments={segments} tone="dark" />
      </div>
    </section>
  );
}

// ── 2. Cash flow: this period, the trend, what is coming ──────────────────
function CashFlowCard({ s }: { s: Summary }) {
  const t = s.total;
  const period = `${SHORT_DATE.format(parseYmd(s.dateFrom))} – ${LONG_DATE.format(parseYmd(s.dateTo))}`;
  const upcoming = [
    { key: '0-30', label: '0–30 gün içinde', amount: s.upcoming.due0To30 },
    { key: '31-60', label: '31–60 gün', amount: s.upcoming.due31To60 },
    { key: '61-90', label: '61–90 gün', amount: s.upcoming.due61To90 },
    { key: '90+', label: '90 günden sonra', amount: s.upcoming.due90Plus },
  ];
  const maxUpcoming = upcoming.reduce((m, x) => (BigInt(x.amount) > m ? BigInt(x.amount) : m), 0n);
  const periodHref = collectionsHref({ dateFrom: s.dateFrom, dateTo: s.dateTo });

  return (
    <Card title="Nakit Akışı" subtitle={`Dönem: ${period}`}>
      <Link href={periodHref} className={`-m-2 block rounded-xl p-2 hover:bg-slate-50 ${CLICKABLE}`}>
        <p className="text-sm text-slate-500">Bu dönem tahsil edilen</p>
        <p className="mt-1 text-3xl font-bold tabular-nums text-slate-900">{tl(t.collectedInPeriod)}</p>
      </Link>

      <Link href={periodHref} className={`mt-5 block rounded-xl bg-slate-50 p-4 hover:bg-slate-100 ${CLICKABLE}`}>
        <div className="flex items-baseline justify-between gap-3">
          <p className="text-sm text-slate-600">Bu dönem vadesi gelen taksitlerin ödenen kısmı</p>
          <p className="text-xl font-semibold tabular-nums text-emerald-600">{formatBps(t.periodCollectionBps)}</p>
        </div>
        <div className="mt-2">
          <ProgressBar bps={t.periodCollectionBps} colorClass="bg-emerald-500" label="Dönem tahsilat oranı" size="h-3" />
        </div>
        <p className="mt-2 text-xs tabular-nums text-slate-500">
          {tl(t.paidOfDueInPeriod)} ödendi · vadesi gelen {tl(t.dueInPeriod)}
        </p>
      </Link>

      <CollectionsTrend monthly={s.monthlyCollections} />

      <h3 className="mt-6 text-sm font-medium text-slate-700">Beklenen tahsilat</h3>
      <ul className="mt-3 grid gap-2.5">
        {upcoming.map((u) => (
          <li key={u.key} className="grid grid-cols-[7.5rem_1fr_auto] items-center gap-3 text-sm">
            <span className="text-slate-600">{u.label}</span>
            <ProgressBar bps={maxUpcoming > 0n ? shareBps(u.amount, maxUpcoming) : 0} colorClass="bg-sky-400" label={`Beklenen tahsilat, ${u.label}`} />
            <span className="w-28 text-right font-medium tabular-nums text-slate-900">{tl(u.amount)}</span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

const maxOf = (amounts: readonly string[]): bigint => amounts.reduce((m, a) => (BigInt(a) > m ? BigInt(a) : m), 0n);
// Bar height in % of the tallest bar; a non-zero amount always shows a sliver.
const barHeight = (amount: string, max: bigint): string => {
  const bps = max > 0n ? (shareBps(amount, max) ?? 0) : 0;
  return `${Math.max(bps / 100, BigInt(amount) > 0n ? 2 : 0)}%`;
};

// The six-month trend with an in-place drill-down: a bar opens that month
// day by day in the same spot; "Geri Dön" zooms back out.
function CollectionsTrend({ monthly }: { monthly: Summary['monthlyCollections'] }) {
  const [drilledMonth, setDrilledMonth] = useState<string | null>(null);
  // Keyboard users land back on the bar they opened.
  const bars = useRef(new Map<string, HTMLButtonElement>());
  const returnTo = useRef<string | null>(null);

  useEffect(() => {
    if (drilledMonth === null && returnTo.current !== null) {
      bars.current.get(returnTo.current)?.focus();
      returnTo.current = null;
    }
  }, [drilledMonth]);

  if (drilledMonth !== null) {
    return (
      <DailyCollectionsChart
        month={drilledMonth}
        onBack={() => {
          returnTo.current = drilledMonth;
          setDrilledMonth(null);
        }}
      />
    );
  }

  const maxMonth = maxOf(monthly.map((m) => m.amount));
  return (
    <div className="motion-safe:animate-fade-in">
      <div className="mt-6 flex items-baseline justify-between gap-3">
        <h3 className="text-sm font-medium text-slate-700">Son 6 ayın tahsilatı</h3>
        <p className="text-xs text-slate-400">Günlük döküm için bir aya tıklayın</p>
      </div>
      <div className="mt-3 flex h-40 items-end gap-3" role="group" aria-label={`Aylık tahsilat: ${monthly.map((m) => `${MONTH_LONG.format(parseYmd(`${m.month}-01`))} ${tl(m.amount)}`).join(', ')}`}>
        {monthly.map((m, i) => {
          const current = i === monthly.length - 1;
          return (
            <button
              key={m.month}
              type="button"
              ref={(el) => {
                if (el) bars.current.set(m.month, el);
                else bars.current.delete(m.month);
              }}
              onClick={() => setDrilledMonth(m.month)}
              aria-label={`${MONTH_LONG.format(parseYmd(`${m.month}-01`))}: ${tl(m.amount)} — günlük dökümü göster`}
              className={`group flex h-full flex-1 flex-col items-center justify-end gap-1.5 rounded-lg ${CLICKABLE}`}
            >
              <span className={`text-[11px] font-medium tabular-nums ${current ? 'text-slate-900' : 'text-slate-400'}`}>{BigInt(m.amount) > 0n ? tl(m.amount).replace(' ₺', '') : ''}</span>
              <div
                title={`${MONTH_LONG.format(parseYmd(`${m.month}-01`))}: ${tl(m.amount)}`}
                className={`w-full max-w-12 rounded-t-lg transition-[height] duration-700 ${current ? 'bg-emerald-500' : 'bg-slate-300 group-hover:bg-slate-400'}`}
                style={{ height: barHeight(m.amount, maxMonth) }}
              />
              <span className={`text-xs ${current ? 'font-semibold text-slate-900' : 'text-slate-500'}`}>{MONTH.format(parseYmd(`${m.month}-01`))}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

// One month, day by day. Each day with cash opens the collections list for
// that day — the records behind the bar.
function DailyCollectionsChart({ month, onBack }: { month: string; onBack: () => void }) {
  const query = useExecutiveDailyCollections(month);
  const back = useRef<HTMLButtonElement>(null);
  const monthName = MONTH_LONG.format(parseYmd(`${month}-01`));

  useEffect(() => {
    back.current?.focus();
  }, []);

  return (
    <div className="motion-safe:animate-fade-in">
      <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
        <button
          ref={back}
          type="button"
          onClick={onBack}
          className={`inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-sm font-medium text-white shadow-sm hover:bg-slate-700 ${CLICKABLE}`}
        >
          <span aria-hidden>←</span> Geri Dön
        </button>
        <div className="text-right">
          <h3 className="text-sm font-medium text-slate-700">{monthName} — günlük tahsilat</h3>
          {query.isSuccess ? <p className="text-lg font-semibold tabular-nums text-slate-900">{tl(query.data.total)}</p> : null}
        </div>
      </div>

      {query.isPending ? (
        <div aria-busy aria-label={`${monthName} günlük tahsilatı yükleniyor`} className="mt-3 h-40 animate-pulse rounded-xl bg-slate-100" />
      ) : query.isError ? (
        <p role="alert" className="mt-3 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          {getApiErrorMessage(query.error, 'Günlük tahsilat yüklenemedi.')}
        </p>
      ) : (
        <DailyBars data={query.data} />
      )}
    </div>
  );
}

function DailyBars({ data }: { data: ExecutiveDailyCollections }) {
  const max = maxOf(data.days.map((d) => d.amount));
  const last = data.days.length;
  return (
    <>
      <div
        className="mt-3 flex h-40 items-end gap-px sm:gap-0.5"
        role="group"
        aria-label={`${MONTH_LONG.format(parseYmd(`${data.month}-01`))} günlük tahsilat: ${data.days
          .filter((d) => BigInt(d.amount) > 0n)
          .map((d) => `${SHORT_DATE.format(parseYmd(d.date))} ${tl(d.amount)}`)
          .join(', ') || 'tahsilat yok'}`}
      >
        {data.days.map((d) => {
          const future = d.date > data.asOf;
          const today = d.date === data.asOf;
          const hasCash = BigInt(d.amount) > 0n;
          const tip = `${LONG_DATE.format(parseYmd(d.date))}: ${future ? 'henüz gelmedi' : `${tl(d.amount)} · ${formatCount(d.count)} tahsilat`}`;
          const bar = (
            <div
              title={tip}
              className={`w-full rounded-t-sm transition-[height] duration-500 ${today ? 'bg-emerald-500' : hasCash ? 'bg-sky-400 group-hover:bg-sky-500' : ''}`}
              style={{ height: barHeight(d.amount, max) }}
            />
          );
          const cell = `group flex h-full min-w-0 flex-1 flex-col items-center justify-end rounded-sm ${future ? 'bg-slate-50' : ''}`;
          return hasCash ? (
            <Link key={d.date} href={collectionsHref({ dateFrom: d.date, dateTo: d.date })} aria-label={`${tip} — tahsilatları aç`} className={`${cell} ${CLICKABLE}`}>
              {bar}
            </Link>
          ) : (
            <div key={d.date} aria-hidden className={cell}>
              {bar}
            </div>
          );
        })}
      </div>
      <div aria-hidden className="mt-1.5 flex gap-px text-[10px] tabular-nums text-slate-400 sm:gap-0.5">
        {data.days.map((d) => {
          const dayNo = Number(d.date.slice(8));
          const labelled = dayNo === 1 || dayNo % 5 === 0 || dayNo === last;
          return (
            <span key={d.date} className={`min-w-0 flex-1 text-center ${d.date === data.asOf ? 'font-semibold text-slate-900' : ''}`}>
              {labelled || d.date === data.asOf ? dayNo : ''}
            </span>
          );
        })}
      </div>
      {BigInt(data.total) === 0n ? <p className="mt-3 text-sm text-slate-500">Bu ay tahsilat yok.</p> : null}
    </>
  );
}

// ── 3. Risk: healthy vs overdue, and how late ─────────────────────────────
function RiskCard({ s }: { s: Summary }) {
  const router = useRouter();
  const t = s.total;
  const open = BigInt(t.notYetDue) + BigInt(t.overdue);
  const healthyBps = shareBps(t.notYetDue, open);
  const aging: Segment[] = BUCKETS.map((b) => ({ key: b.key, label: b.label, amount: t.overdueByBucket[b.key], colorClass: b.colorClass, href: filesHref({ agingBucket: b.key }) }));
  const onTimeHref = filesHref({ health: 'ON_TIME' });
  const overdueHref = filesHref({ health: 'OVERDUE' });

  return (
    <Card title="Risk Özeti" subtitle="Açık bakiyenin ne kadarı zamanında, ne kadarı gecikmede">
      <div className="flex flex-wrap items-center gap-6">
        <Donut
          bps={healthyBps}
          fill="#10b981"
          rest="#f43f5e"
          centerLabel={formatBps(healthyBps)}
          centerSub="sağlıklı"
          label={`Açık bakiyenin ${formatBps(healthyBps)} kadarı zamanında, ${formatBps(t.overdueShareBps)} kadarı gecikmede`}
          onPick={(part) => router.push(part === 'fill' ? onTimeHref : overdueHref)}
        />
        <div className="grid flex-1 gap-4">
          <Link href={onTimeHref} className={`-m-2 block rounded-xl p-2 hover:bg-slate-50 ${CLICKABLE}`}>
            <p className="flex items-center gap-2 text-sm text-slate-500">
              <span aria-hidden className="size-2.5 rounded-full bg-emerald-500" /> Zamanında (vadesi gelmemiş)
            </p>
            <p className="text-2xl font-semibold tabular-nums text-slate-900">{tl(t.notYetDue)}</p>
          </Link>
          <Link href={overdueHref} className={`-m-2 block rounded-xl p-2 hover:bg-slate-50 ${CLICKABLE}`}>
            <p className="flex items-center gap-2 text-sm text-slate-500">
              <span aria-hidden className="size-2.5 rounded-full bg-rose-500" /> Gecikmede
            </p>
            <p className="text-2xl font-semibold tabular-nums text-rose-600">{tl(t.overdue)}</p>
          </Link>
          <Link href={overdueHref} className={`text-sm text-slate-600 underline-offset-2 hover:underline ${CLICKABLE}`}>
            <span className="font-semibold text-slate-900">{formatCount(t.overdueFileCount)}</span> / {formatCount(t.activeFileCount)} aktif dosyada gecikme var
          </Link>
        </div>
      </div>

      <h3 className="mt-6 text-sm font-medium text-slate-700">Gecikmenin süresi</h3>
      {BigInt(t.overdue) > 0n ? (
        <>
          <div className="mt-3">
            <StackedBar segments={aging} height="h-3" label="Gecikmiş tutarın gecikme süresine göre dağılımı" />
          </div>
          <ul className="mt-4 grid gap-2 text-sm">
            {aging.map((a) => (
              <li key={a.key}>
                <Link href={a.href ?? overdueHref} className={`-mx-2 flex items-center justify-between gap-3 rounded-lg px-2 py-1 hover:bg-slate-50 ${CLICKABLE}`}>
                <span className="flex items-center gap-2 text-slate-600">
                  <span aria-hidden className={`size-2.5 rounded-full ${a.colorClass}`} />
                  {a.label}
                </span>
                <span className="tabular-nums">
                  <span className="font-medium text-slate-900">{tl(a.amount)}</span>
                  <span className="ml-2 inline-block w-14 text-right text-slate-500">{formatBps(shareBps(a.amount, BigInt(t.overdue)))}</span>
                </span>
                </Link>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="mt-3 rounded-xl bg-emerald-50 p-3 text-sm text-emerald-800">Gecikmiş alacak yok.</p>
      )}
    </Card>
  );
}

// ── 4. Branches, best first ───────────────────────────────────────────────
function BranchComparison({ s }: { s: Summary }) {
  const branches = s.branches;
  const showWinner = branches.length > 1 && branches[0]?.periodCollectionBps !== null;
  return (
    <Card title="Şube Karşılaştırması" subtitle="Bu dönem vadesi gelen taksitlerin ödenme oranına göre sıralı">
      {branches.length === 0 ? (
        <p className="text-sm text-slate-500">Henüz şube verisi yok.</p>
      ) : (
        <ol className="grid gap-3">
          {branches.map((b) => (
            <BranchRow key={b.branchId} b={b} winner={showWinner && b.rank === 1} period={{ dateFrom: s.dateFrom, dateTo: s.dateTo }} />
          ))}
        </ol>
      )}
      <p className="mt-4 text-xs text-slate-500">Eşitlikte gecikme oranı düşük olan şube önde yer alır.</p>
    </Card>
  );
}

function BranchRow({ b, winner, period }: { b: ExecutiveBranchFigures; winner: boolean; period: { dateFrom: string; dateTo: string } }) {
  const collected = collectionsHref({ ...period, branchId: b.branchId });
  return (
    <li className={`grid gap-4 rounded-xl border p-4 md:grid-cols-[minmax(12rem,1.2fr)_1fr_1fr_auto] md:items-center ${winner ? 'border-emerald-200 bg-emerald-50/50' : 'border-slate-200'}`}>
      <div className="flex items-center gap-3">
        <span className={`flex size-9 shrink-0 items-center justify-center rounded-full text-sm font-bold ${winner ? 'bg-emerald-600 text-white' : 'bg-slate-100 text-slate-600'}`}>{b.rank}</span>
        <div className="min-w-0">
          <Link href={filesHref({ branchId: b.branchId })} className={`block truncate font-semibold text-slate-900 underline-offset-2 hover:underline ${CLICKABLE}`}>
            {b.branchName}
          </Link>
          {winner ? (
            <p className="text-xs font-medium text-emerald-700">En iyi performans</p>
          ) : (
            <p className="text-xs text-slate-500">{formatCount(b.activeFileCount)} aktif dosya</p>
          )}
        </div>
      </div>
      <Metric label="Dönem tahsilat oranı" bps={b.periodCollectionBps} colorClass="bg-emerald-500" valueClass="text-emerald-700" href={collected} />
      <Metric label="Gecikme oranı" bps={b.overdueShareBps} colorClass="bg-rose-500" valueClass="text-rose-600" href={filesHref({ health: 'OVERDUE', branchId: b.branchId })} />
      <Link href={collected} className={`-m-2 block rounded-lg p-2 text-right hover:bg-slate-50 ${CLICKABLE}`}>
        <p className="text-xs text-slate-500">Dönem tahsilatı</p>
        <p className="text-lg font-semibold tabular-nums text-slate-900">{tl(b.collectedInPeriod)}</p>
        <p className="text-xs tabular-nums text-slate-500">Portföy {tl(b.totalDebt)}</p>
      </Link>
    </li>
  );
}

function Metric({ label, bps, colorClass, valueClass, href }: { label: string; bps: number | null; colorClass: string; valueClass: string; href: string }) {
  return (
    <Link href={href} className={`-m-2 block rounded-lg p-2 hover:bg-slate-50 ${CLICKABLE}`}>
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-xs text-slate-500">{label}</span>
        <span className={`text-base font-semibold tabular-nums ${bps === null ? 'text-slate-400' : valueClass}`}>{formatBps(bps)}</span>
      </div>
      <div className="mt-1.5">
        <ProgressBar bps={bps} colorClass={colorClass} label={label} />
      </div>
    </Link>
  );
}
