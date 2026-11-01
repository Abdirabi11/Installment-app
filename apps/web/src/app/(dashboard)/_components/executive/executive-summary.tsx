'use client';

import type { ExecutiveBranchFigures, ExecutiveMonth, ExecutiveOverdueBucket, ExecutivePersonnel, ReceivableTypeInput, ExecutiveSummary as Summary } from '@alacak-takip/shared';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { createContext, useContext, useState } from 'react';

import { CompareCashFlow, CompareMonthOutlook, ComparePortfolio, CompareRisk } from './compare-charts';
import { MonthOutlookChart } from './month-outlook-chart';
import { ReceivableTypeChart } from './receivable-type-chart';
import { CLICKABLE, Card, Donut, ProgressBar, SegmentLegend, StackedBar, shareBps, tl, type Segment } from './visuals';
import { collectionsHref, filesHref, monthRange } from '@/lib/drilldown';
import { getApiErrorMessage } from '@/lib/errors';
import { useExecutiveSummary } from '@/lib/executive-api';
import { viewReceivableType, type DashboardView } from '@/lib/dashboard-view';
import { formatBps, formatCount } from '@/lib/money-format';

// The Alacak Türü the dashboard shows (Tedavi / Ortodonti view): every
// drill-down link below carries it, so a list opened from a chart shows
// exactly what the chart counted (§4). undefined: both types.
const DrillType = createContext<ReceivableTypeInput | undefined>(undefined);
export const useDrillType = (): ReceivableTypeInput | undefined => useContext(DrillType);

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

export function ExecutiveSummary({ dateFrom, dateTo, view = 'ALL' }: { dateFrom?: string | undefined; dateTo?: string | undefined; view?: DashboardView }) {
  const receivableType = viewReceivableType(view);
  const query = useExecutiveSummary({ dateFrom, dateTo, receivableType }, true);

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
  if (view === 'COMPARE') {
    return (
      <div className="grid gap-6">
        <ComparePortfolio s={s} />
        <CompareMonthOutlook s={s} />
        <div className="grid gap-6 lg:grid-cols-2">
          <CompareCashFlow s={s} />
          <CompareRisk s={s} />
          <ReceivableTypeChart s={s} />
        </div>
        <p className="text-xs text-slate-500">Şube ve personel tabloları iki alacak türünün toplamını gösterir; bir türe göre görmek için Tedavi veya Ortodonti görünümünü seçin.</p>
        {s.scopeBranchId === null && <BranchComparison s={s} />}
        <PersonnelScorecard s={s} />
      </div>
    );
  }
  return (
    <DrillType.Provider value={receivableType}>
      <div className="grid gap-6">
        <PortfolioHero s={s} />
        <MonthOutlookChart s={s} type={receivableType} />
        <div className="grid gap-6 lg:grid-cols-2">
          <CashFlowCard s={s} />
          <RiskCard s={s} />
          {/* One type shown: its split is 100 % — the chart adds nothing. */}
          {receivableType === undefined && <ReceivableTypeChart s={s} />}
        </div>
        {/* A branch manager's summary covers one branch: nothing to compare. */}
        {s.scopeBranchId === null && <BranchComparison s={s} />}
        <PersonnelScorecard s={s} />
      </div>
    </DrillType.Provider>
  );
}

// ── 1. Portfolio: total debt vs collected ─────────────────────────────────
function PortfolioHero({ s }: { s: Summary }) {
  const type = useDrillType();
  const t = s.total;
  const segments: Segment[] = [
    { key: 'settled', label: 'Tahsil edilen', amount: t.settled, colorClass: 'bg-emerald-400', href: collectionsHref({ type }) },
    { key: 'notYetDue', label: 'Vadesi gelmemiş', amount: t.notYetDue, colorClass: 'bg-sky-400', href: filesHref({ health: 'ON_TIME', type }) },
    { key: 'overdue', label: 'Gecikmede', amount: t.overdue, colorClass: 'bg-rose-500', href: filesHref({ health: 'OVERDUE', type }) },
  ];
  return (
    <section className="overflow-hidden rounded-2xl bg-gradient-to-br from-slate-900 via-slate-900 to-slate-800 p-6 text-white shadow-lg sm:p-8">
      <div className="flex flex-wrap items-start justify-between gap-6">
        <div>
          <p className="text-sm font-medium uppercase tracking-wider text-slate-400">
            {s.scopeBranchId === null ? 'Yönetici Özeti' : `Şube Özeti${s.branches[0] ? ` · ${s.branches[0].branchName}` : ''}`}
          </p>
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
  const type = useDrillType();
  const t = s.total;
  // Apple Health style: picking a bar re-points the figures above the
  // chart at that month; the chart itself stays put.
  const [selectedMonth, setSelectedMonth] = useState<string | null>(null);
  const picked = s.monthlyCollections.find((m) => m.month === selectedMonth) ?? null;

  const shown = picked
    ? {
        period: MONTH_LONG.format(parseYmd(`${picked.month}-01`)),
        collected: picked.amount,
        due: picked.dueInMonth,
        paidOfDue: picked.paidOfDueInMonth,
        // Same rule as the server's periodCollectionBps (floored, null when nothing was due).
        bps: shareBps(picked.paidOfDueInMonth, BigInt(picked.dueInMonth)),
        href: collectionsHref({ ...monthRange(picked.month), type }),
      }
    : {
        period: `${SHORT_DATE.format(parseYmd(s.dateFrom))} – ${LONG_DATE.format(parseYmd(s.dateTo))}`,
        collected: t.collectedInPeriod,
        due: t.dueInPeriod,
        paidOfDue: t.paidOfDueInPeriod,
        bps: t.periodCollectionBps,
        href: collectionsHref({ dateFrom: s.dateFrom, dateTo: s.dateTo, type }),
      };

  const upcoming = [
    { key: '0-30', label: '0–30 gün içinde', amount: s.upcoming.due0To30 },
    { key: '31-60', label: '31–60 gün', amount: s.upcoming.due31To60 },
    { key: '61-90', label: '61–90 gün', amount: s.upcoming.due61To90 },
    { key: '90+', label: '90 günden sonra', amount: s.upcoming.due90Plus },
  ];
  const maxUpcoming = upcoming.reduce((m, x) => (BigInt(x.amount) > m ? BigInt(x.amount) : m), 0n);

  return (
    <Card
      title="Nakit Akışı"
      subtitle={`Dönem: ${shown.period}`}
      action={
        picked ? (
          <button
            type="button"
            onClick={() => setSelectedMonth(null)}
            className={`inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-600 hover:bg-slate-200 ${CLICKABLE}`}
          >
            <span aria-hidden>×</span> Mevcut Dönem
          </button>
        ) : null
      }
    >
      <div aria-live="polite" className="sr-only">
        {picked ? `${shown.period} seçildi` : ''}
      </div>
      <Link href={shown.href} className={`-m-2 block rounded-xl p-2 hover:bg-slate-50 ${CLICKABLE}`}>
        <p className="text-sm text-slate-500">Bu dönem tahsil edilen</p>
        <p className="mt-1 text-3xl font-bold tabular-nums text-slate-900">{tl(shown.collected)}</p>
      </Link>

      <Link href={shown.href} className={`mt-5 block rounded-xl bg-slate-50 p-4 hover:bg-slate-100 ${CLICKABLE}`}>
        <div className="flex items-baseline justify-between gap-3">
          <p className="text-sm text-slate-600">Bu dönem vadesi gelen taksitlerin ödenen kısmı</p>
          <p className="text-xl font-semibold tabular-nums text-emerald-600">{formatBps(shown.bps)}</p>
        </div>
        <div className="mt-2">
          <ProgressBar bps={shown.bps} colorClass="bg-emerald-500" label="Dönem tahsilat oranı" size="h-3" />
        </div>
        <p className="mt-2 text-xs tabular-nums text-slate-500">
          {tl(shown.paidOfDue)} ödendi · vadesi gelen {tl(shown.due)}
        </p>
      </Link>

      <CollectionsTrend
        monthly={s.monthlyCollections}
        // The resolved month, not the raw state: if a refetch rolls the six
        // months forward past the selection, nothing stays faded.
        selected={picked?.month ?? null}
        // A second tap on the selected bar clears it, as in Health.
        onSelect={(month) => setSelectedMonth((prev) => (prev === month ? null : month))}
      />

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

// The six-month trend. The selected month (or, with none, the current one)
// is drawn in colour; with a selection the other bars fade back.
function CollectionsTrend({
  monthly,
  selected,
  onSelect,
}: {
  monthly: ExecutiveMonth[];
  selected: string | null;
  onSelect: (month: string) => void;
}) {
  const maxMonth = monthly.reduce((m, x) => (BigInt(x.amount) > m ? BigInt(x.amount) : m), 0n);
  const active = selected ?? monthly.at(-1)?.month ?? null;
  return (
    <>
      <div className="mt-6 flex items-baseline justify-between gap-3">
        <h3 className="text-sm font-medium text-slate-700">Son 6 ayın tahsilatı</h3>
        <p className="text-xs text-slate-400">Ayrıntı için bir aya dokunun</p>
      </div>
      <div className="mt-3 flex h-40 items-end gap-3" role="group" aria-label={`Aylık tahsilat: ${monthly.map((m) => `${MONTH_LONG.format(parseYmd(`${m.month}-01`))} ${tl(m.amount)}`).join(', ')}`}>
        {monthly.map((m) => {
          const bps = maxMonth > 0n ? (shareBps(m.amount, maxMonth) ?? 0) : 0;
          const isActive = m.month === active;
          const faded = selected !== null && m.month !== selected;
          return (
            <button
              key={m.month}
              type="button"
              onClick={() => onSelect(m.month)}
              aria-pressed={m.month === selected}
              aria-label={`${MONTH_LONG.format(parseYmd(`${m.month}-01`))}: ${tl(m.amount)} — rakamları bu aya göre göster`}
              className={`group flex h-full flex-1 flex-col items-center justify-end gap-1.5 rounded-lg transition-opacity duration-300 ${faded ? 'opacity-50 hover:opacity-80' : 'opacity-100'} ${CLICKABLE}`}
            >
              <span className={`text-[11px] font-medium tabular-nums ${isActive ? 'text-slate-900' : 'text-slate-400'}`}>{BigInt(m.amount) > 0n ? tl(m.amount).replace(' ₺', '') : ''}</span>
              <div
                title={`${MONTH_LONG.format(parseYmd(`${m.month}-01`))}: ${tl(m.amount)}`}
                className={`w-full max-w-12 rounded-t-lg transition-[height,background-color] duration-700 ${isActive ? 'bg-emerald-500' : 'bg-slate-300 group-hover:bg-slate-400'}`}
                style={{ height: `${Math.max(bps / 100, BigInt(m.amount) > 0n ? 2 : 0)}%` }}
              />
              <span className={`text-xs ${isActive ? 'font-semibold text-slate-900' : 'text-slate-500'}`}>{MONTH.format(parseYmd(`${m.month}-01`))}</span>
            </button>
          );
        })}
      </div>
    </>
  );
}

// ── 3. Risk: healthy vs overdue, and how late ─────────────────────────────
function RiskCard({ s }: { s: Summary }) {
  const type = useDrillType();
  const router = useRouter();
  const t = s.total;
  const open = BigInt(t.notYetDue) + BigInt(t.overdue);
  const healthyBps = shareBps(t.notYetDue, open);
  const aging: Segment[] = BUCKETS.map((b) => ({ key: b.key, label: b.label, amount: t.overdueByBucket[b.key], colorClass: b.colorClass, href: filesHref({ agingBucket: b.key, type }) }));
  const onTimeHref = filesHref({ health: 'ON_TIME', type });
  const overdueHref = filesHref({ health: 'OVERDUE', type });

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

// ── 4. People, most cash first ───────────────────────────────────────────
const PERSONNEL_PREVIEW = 8;

function PersonnelScorecard({ s }: { s: Summary }) {
  const [showAll, setShowAll] = useState(false);
  const people = s.personnelPerformance;
  const shown = showAll ? people : people.slice(0, PERSONNEL_PREVIEW);
  const maxCash = people.reduce((m, p) => (BigInt(p.collectedInPeriod) > m ? BigInt(p.collectedInPeriod) : m), 0n);
  const period = { dateFrom: s.dateFrom, dateTo: s.dateTo };

  return (
    <Card title="Personel Performansı" subtitle="Dönemde en çok tahsilat yapan önde · gecikme oranı: üzerindeki aktif dosyaların gecikmede olanı">
      {people.length === 0 ? (
        <p className="text-sm text-slate-500">Henüz personel verisi yok.</p>
      ) : (
        <>
          <div aria-hidden className="mb-2 hidden grid-cols-[2.25rem_minmax(9rem,1fr)_minmax(10rem,1.4fr)_minmax(10rem,1fr)] gap-4 px-3 text-xs font-medium text-slate-400 md:grid">
            <span />
            <span>Personel</span>
            <span>Dönem tahsilatı</span>
            <span>Gecikme oranı</span>
          </div>
          <ol className="grid gap-2">
            {shown.map((p) => (
              <PersonRow key={p.staffId} p={p} maxCash={maxCash} period={period} top={p.rank === 1 && BigInt(p.collectedInPeriod) > 0n} />
            ))}
          </ol>
          {people.length > PERSONNEL_PREVIEW && (
            <button
              type="button"
              onClick={() => setShowAll((v) => !v)}
              aria-expanded={showAll}
              className={`mt-3 rounded-md text-sm font-medium text-slate-600 underline-offset-2 hover:text-slate-900 hover:underline ${CLICKABLE}`}
            >
              {showAll ? 'Daha az göster' : `Tümünü göster (${formatCount(people.length)})`}
            </button>
          )}
        </>
      )}
    </Card>
  );
}

function PersonRow({ p, maxCash, period, top }: { p: ExecutivePersonnel; maxCash: bigint; period: { dateFrom: string; dateTo: string }; top: boolean }) {
  const type = useDrillType();
  const cashHref = collectionsHref({ ...period, staffId: p.staffId, type });
  const overdueHref = filesHref({ health: 'OVERDUE', staffId: p.staffId, type });
  return (
    <li className={`grid items-center gap-x-4 gap-y-2 rounded-xl border px-3 py-2.5 md:grid-cols-[2.25rem_minmax(9rem,1fr)_minmax(10rem,1.4fr)_minmax(10rem,1fr)] ${top ? 'border-emerald-200 bg-emerald-50/50' : 'border-slate-200'}`}>
      <div className="flex items-center gap-3 md:contents">
        <span className={`flex size-8 shrink-0 items-center justify-center rounded-full text-xs font-bold ${top ? 'bg-emerald-600 text-white' : 'bg-slate-100 text-slate-600'}`}>{p.rank}</span>
        <div className="min-w-0">
          <Link href={cashHref} className={`block truncate font-medium text-slate-900 underline-offset-2 hover:underline ${CLICKABLE}`}>
            {p.name}
          </Link>
          <Link href={filesHref({ staffId: p.staffId, type })} className={`text-xs text-slate-500 underline-offset-2 hover:underline ${CLICKABLE}`}>
            {formatCount(p.activeFiles)} aktif dosya
          </Link>
        </div>
      </div>
      <Link href={cashHref} aria-label={`${p.name}: dönem tahsilatı ${tl(p.collectedInPeriod)} — tahsilatları aç`} className={`-m-1 grid gap-1 rounded-lg p-1 hover:bg-slate-50 ${CLICKABLE}`}>
        <span className="text-sm font-semibold tabular-nums text-slate-900">{tl(p.collectedInPeriod)}</span>
        <ProgressBar bps={maxCash > 0n ? shareBps(p.collectedInPeriod, maxCash) : 0} colorClass="bg-emerald-500" label={`${p.name} dönem tahsilatı`} />
      </Link>
      <Link href={overdueHref} aria-label={`${p.name}: ${formatCount(p.overdueFiles)} / ${formatCount(p.activeFiles)} dosya gecikmede — dosyaları aç`} className={`-m-1 grid gap-1 rounded-lg p-1 hover:bg-slate-50 ${CLICKABLE}`}>
        <span className="flex items-baseline justify-between gap-2 text-sm">
          <span className={`font-semibold tabular-nums ${p.overdueRateBps === null ? 'text-slate-400' : 'text-rose-600'}`}>{formatBps(p.overdueRateBps)}</span>
          <span className="text-xs tabular-nums text-slate-500">
            {formatCount(p.overdueFiles)} / {formatCount(p.activeFiles)} dosya
          </span>
        </span>
        <ProgressBar bps={p.overdueRateBps} colorClass="bg-rose-500" label={`${p.name} gecikme oranı`} />
      </Link>
    </li>
  );
}

// ── 5. Branches, best first ───────────────────────────────────────────────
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
  const type = useDrillType();
  const collected = collectionsHref({ ...period, branchId: b.branchId, type });
  return (
    <li className={`grid gap-4 rounded-xl border p-4 md:grid-cols-[minmax(12rem,1.2fr)_1fr_1fr_auto] md:items-center ${winner ? 'border-emerald-200 bg-emerald-50/50' : 'border-slate-200'}`}>
      <div className="flex items-center gap-3">
        <span className={`flex size-9 shrink-0 items-center justify-center rounded-full text-sm font-bold ${winner ? 'bg-emerald-600 text-white' : 'bg-slate-100 text-slate-600'}`}>{b.rank}</span>
        <div className="min-w-0">
          <Link href={filesHref({ branchId: b.branchId, type })} className={`block truncate font-semibold text-slate-900 underline-offset-2 hover:underline ${CLICKABLE}`}>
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
      <Metric label="Gecikme oranı" bps={b.overdueShareBps} colorClass="bg-rose-500" valueClass="text-rose-600" href={filesHref({ health: 'OVERDUE', branchId: b.branchId, type })} />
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
