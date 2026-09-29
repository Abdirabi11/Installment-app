'use client';

import type { ExecutiveBranchFigures, ExecutiveOverdueBucket, ExecutiveSummary as Summary } from '@alacak-takip/shared';

import { Card, Donut, ProgressBar, SegmentLegend, StackedBar, shareBps, tl, type Segment } from './visuals';
import { getApiErrorMessage } from '@/lib/errors';
import { useExecutiveSummary } from '@/lib/executive-api';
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
    { key: 'settled', label: 'Tahsil edilen', amount: t.settled, colorClass: 'bg-emerald-400' },
    { key: 'notYetDue', label: 'Vadesi gelmemiş', amount: t.notYetDue, colorClass: 'bg-sky-400' },
    { key: 'overdue', label: 'Gecikmede', amount: t.overdue, colorClass: 'bg-rose-500' },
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
  const monthly = s.monthlyCollections;
  const maxMonth = monthly.reduce((m, x) => (BigInt(x.amount) > m ? BigInt(x.amount) : m), 0n);
  const upcoming = [
    { key: '0-30', label: '0–30 gün içinde', amount: s.upcoming.due0To30 },
    { key: '31-60', label: '31–60 gün', amount: s.upcoming.due31To60 },
    { key: '61-90', label: '61–90 gün', amount: s.upcoming.due61To90 },
    { key: '90+', label: '90 günden sonra', amount: s.upcoming.due90Plus },
  ];
  const maxUpcoming = upcoming.reduce((m, x) => (BigInt(x.amount) > m ? BigInt(x.amount) : m), 0n);

  return (
    <Card title="Nakit Akışı" subtitle={`Dönem: ${period}`}>
      <p className="text-sm text-slate-500">Bu dönem tahsil edilen</p>
      <p className="mt-1 text-3xl font-bold tabular-nums text-slate-900">{tl(t.collectedInPeriod)}</p>

      <div className="mt-5 rounded-xl bg-slate-50 p-4">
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
      </div>

      <h3 className="mt-6 text-sm font-medium text-slate-700">Son 6 ayın tahsilatı</h3>
      <div className="mt-3 flex h-40 items-end gap-3" role="img" aria-label={`Aylık tahsilat: ${monthly.map((m) => `${MONTH_LONG.format(parseYmd(`${m.month}-01`))} ${tl(m.amount)}`).join(', ')}`}>
        {monthly.map((m, i) => {
          const bps = maxMonth > 0n ? (shareBps(m.amount, maxMonth) ?? 0) : 0;
          const current = i === monthly.length - 1;
          return (
            <div key={m.month} className="flex h-full flex-1 flex-col items-center justify-end gap-1.5">
              <span className={`text-[11px] font-medium tabular-nums ${current ? 'text-slate-900' : 'text-slate-400'}`}>{BigInt(m.amount) > 0n ? tl(m.amount).replace(' ₺', '') : ''}</span>
              <div
                title={`${MONTH_LONG.format(parseYmd(`${m.month}-01`))}: ${tl(m.amount)}`}
                className={`w-full max-w-12 rounded-t-lg transition-[height] duration-700 ${current ? 'bg-emerald-500' : 'bg-slate-300'}`}
                style={{ height: `${Math.max(bps / 100, BigInt(m.amount) > 0n ? 2 : 0)}%` }}
              />
              <span className={`text-xs ${current ? 'font-semibold text-slate-900' : 'text-slate-500'}`}>{MONTH.format(parseYmd(`${m.month}-01`))}</span>
            </div>
          );
        })}
      </div>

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

// ── 3. Risk: healthy vs overdue, and how late ─────────────────────────────
function RiskCard({ s }: { s: Summary }) {
  const t = s.total;
  const open = BigInt(t.notYetDue) + BigInt(t.overdue);
  const healthyBps = shareBps(t.notYetDue, open);
  const aging: Segment[] = BUCKETS.map((b) => ({ key: b.key, label: b.label, amount: t.overdueByBucket[b.key], colorClass: b.colorClass }));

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
        />
        <dl className="grid flex-1 gap-4">
          <div>
            <dt className="flex items-center gap-2 text-sm text-slate-500">
              <span aria-hidden className="size-2.5 rounded-full bg-emerald-500" /> Zamanında (vadesi gelmemiş)
            </dt>
            <dd className="text-2xl font-semibold tabular-nums text-slate-900">{tl(t.notYetDue)}</dd>
          </div>
          <div>
            <dt className="flex items-center gap-2 text-sm text-slate-500">
              <span aria-hidden className="size-2.5 rounded-full bg-rose-500" /> Gecikmede
            </dt>
            <dd className="text-2xl font-semibold tabular-nums text-rose-600">{tl(t.overdue)}</dd>
          </div>
          <p className="text-sm text-slate-600">
            <span className="font-semibold text-slate-900">{formatCount(t.overdueFileCount)}</span> / {formatCount(t.activeFileCount)} aktif dosyada gecikme var
          </p>
        </dl>
      </div>

      <h3 className="mt-6 text-sm font-medium text-slate-700">Gecikmenin süresi</h3>
      {BigInt(t.overdue) > 0n ? (
        <>
          <div className="mt-3">
            <StackedBar segments={aging} height="h-3" label="Gecikmiş tutarın gecikme süresine göre dağılımı" />
          </div>
          <ul className="mt-4 grid gap-2 text-sm">
            {aging.map((a) => (
              <li key={a.key} className="flex items-center justify-between gap-3">
                <span className="flex items-center gap-2 text-slate-600">
                  <span aria-hidden className={`size-2.5 rounded-full ${a.colorClass}`} />
                  {a.label}
                </span>
                <span className="tabular-nums">
                  <span className="font-medium text-slate-900">{tl(a.amount)}</span>
                  <span className="ml-2 inline-block w-14 text-right text-slate-500">{formatBps(shareBps(a.amount, BigInt(t.overdue)))}</span>
                </span>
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
            <BranchRow key={b.branchId} b={b} winner={showWinner && b.rank === 1} />
          ))}
        </ol>
      )}
      <p className="mt-4 text-xs text-slate-500">Eşitlikte gecikme oranı düşük olan şube önde yer alır.</p>
    </Card>
  );
}

function BranchRow({ b, winner }: { b: ExecutiveBranchFigures; winner: boolean }) {
  return (
    <li className={`grid gap-4 rounded-xl border p-4 md:grid-cols-[minmax(12rem,1.2fr)_1fr_1fr_auto] md:items-center ${winner ? 'border-emerald-200 bg-emerald-50/50' : 'border-slate-200'}`}>
      <div className="flex items-center gap-3">
        <span className={`flex size-9 shrink-0 items-center justify-center rounded-full text-sm font-bold ${winner ? 'bg-emerald-600 text-white' : 'bg-slate-100 text-slate-600'}`}>{b.rank}</span>
        <div className="min-w-0">
          <p className="truncate font-semibold text-slate-900">{b.branchName}</p>
          {winner ? (
            <p className="text-xs font-medium text-emerald-700">En iyi performans</p>
          ) : (
            <p className="text-xs text-slate-500">{formatCount(b.activeFileCount)} aktif dosya</p>
          )}
        </div>
      </div>
      <Metric label="Dönem tahsilat oranı" bps={b.periodCollectionBps} colorClass="bg-emerald-500" valueClass="text-emerald-700" />
      <Metric label="Gecikme oranı" bps={b.overdueShareBps} colorClass="bg-rose-500" valueClass="text-rose-600" />
      <div className="text-right">
        <p className="text-xs text-slate-500">Dönem tahsilatı</p>
        <p className="text-lg font-semibold tabular-nums text-slate-900">{tl(b.collectedInPeriod)}</p>
        <p className="text-xs tabular-nums text-slate-500">Portföy {tl(b.totalDebt)}</p>
      </div>
    </li>
  );
}

function Metric({ label, bps, colorClass, valueClass }: { label: string; bps: number | null; colorClass: string; valueClass: string }) {
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-xs text-slate-500">{label}</span>
        <span className={`text-base font-semibold tabular-nums ${bps === null ? 'text-slate-400' : valueClass}`}>{formatBps(bps)}</span>
      </div>
      <div className="mt-1.5">
        <ProgressBar bps={bps} colorClass={colorClass} label={label} />
      </div>
    </div>
  );
}
