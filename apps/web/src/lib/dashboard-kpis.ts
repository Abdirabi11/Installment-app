import type { DashboardKpiFigures, ReceivableTypeInput } from '@alacak-takip/shared';

import { formatDashboardAmount } from './dashboard-money';
import { collectionsHref, filesDueHref, filesHref } from './drilldown';
import { formatBps, formatCount, formatDecimal } from './money-format';

// §4 dashboard KPIs: the ten "Ana KPI kartları" first (Toplam Açık Alacak …
// Risk Altındaki Alacak), then the remaining indicators.
// Each with the list it opens; the list gets the same type, branch, staff
// and period, so it shows what the card counts.

export type KpiContext = {
  dateFrom: string; // YYYY-MM-DD, the period the figures cover
  dateTo: string;
  today: string;
  // "Bu Ay" when the period is the default month-to-date, else "Dönem".
  periodWord: 'Bu Ay' | 'Dönem';
  branchId?: string | undefined;
  staffId?: string | undefined;
};

type Kind = 'money' | 'count' | 'bps' | 'score';
export type KpiDef = {
  key: keyof DashboardKpiFigures;
  label: (ctx: KpiContext) => string;
  kind: Kind;
  href?: (ctx: KpiContext, type: ReceivableTypeInput | undefined) => string | undefined;
};

const scope = (ctx: KpiContext) => ({
  ...(ctx.branchId ? { branchId: ctx.branchId } : {}),
  ...(ctx.staffId ? { staffId: ctx.staffId } : {}),
});

export const KPI_DEFS: readonly KpiDef[] = [
  // ── §4 "Ana KPI kartları", in the spec's order and names ──
  { key: 'totalOutstandingBalance', label: () => 'Toplam Açık Alacak', kind: 'money', href: (c, type) => filesHref({ ...scope(c), type }) },
  { key: 'totalOverdueAmount', label: () => 'Toplam Gecikmiş Alacak', kind: 'money', href: (c, type) => filesHref({ ...scope(c), health: 'OVERDUE', type }) },
  {
    key: 'dueTodayAmount',
    label: () => 'Bugün Vadesi Gelen',
    kind: 'money',
    href: (c, type) => filesDueHref({ dueDateFrom: c.today, dueDateTo: c.today, type }),
  },
  {
    key: 'dueInPeriod',
    label: (c) => `${c.periodWord} Vadesi Gelen`,
    kind: 'money',
    href: (c, type) => filesDueHref({ dueDateFrom: c.dateFrom, dueDateTo: c.dateTo, type }),
  },
  {
    key: 'totalCollectedInPeriod',
    label: (c) => `${c.periodWord} Tahsil Edilen`,
    kind: 'money',
    href: (c, type) => collectionsHref({ ...scope(c), dateFrom: c.dateFrom, dateTo: c.dateTo, type }),
  },
  { key: 'collectionRateBps', label: () => 'Tahsilat Oranı', kind: 'bps' },
  // Files handed to (or in) legal proceedings — Hukuki Takip is phase 2 (§42).
  { key: 'legalFollowUpAmount', label: () => 'Hukuki Takipteki Alacak', kind: 'money' },
  // The promise list has no Alacak Türü filter: it opens on the combined view only.
  { key: 'todayPromiseCount', label: () => 'Bugünkü Ödeme Sözleri', kind: 'count', href: (c, type) => (type ? undefined : `/promises?status=PENDING&dateFrom=${c.today}&dateTo=${c.today}`) },
  { key: 'brokenPromiseCount', label: () => 'Tutulmayan Ödeme Sözleri', kind: 'count', href: (c, type) => (type ? undefined : `/promises?status=BROKEN&dateFrom=${c.dateFrom}&dateTo=${c.dateTo}`) },
  // Overdue from the §20 "Yüksek Risk" class on (Sistem Ayarları, default 31+ gün).
  { key: 'atRiskAmount', label: () => 'Risk Altındaki Alacak', kind: 'money', href: (_c, type) => `/overdue${type ? `?type=${type}` : ''}` },
  // ── further indicators ──
  { key: 'notYetDueAmount', label: () => 'Vadesi Gelmemiş', kind: 'money', href: (c, type) => filesHref({ ...scope(c), health: 'ON_TIME', type }) },
  {
    key: 'totalCollectedToday',
    label: () => 'Bugün Tahsil Edilen',
    kind: 'money',
    href: (c, type) => collectionsHref({ ...scope(c), dateFrom: c.today, dateTo: c.today, type }),
  },
  { key: 'overdueCustomerCount', label: () => 'Gecikmedeki Müşteri', kind: 'count', href: (c, type) => filesHref({ ...scope(c), health: 'OVERDUE', type }) },
  { key: 'overdueFileCount', label: () => 'Gecikmedeki Dosya', kind: 'count', href: (c, type) => filesHref({ ...scope(c), health: 'OVERDUE', type }) },
  { key: 'pendingPromiseCount', label: () => 'Bekleyen Ödeme Sözü', kind: 'count', href: (_c, type) => (type ? undefined : '/promises?status=PENDING') },
  { key: 'activeFileCount', label: () => 'Aktif Dosya', kind: 'count', href: (c, type) => filesHref({ ...scope(c), type }) },
  { key: 'totalFileCount', label: () => 'Toplam Dosya', kind: 'count' },
  { key: 'openTaskCount', label: () => 'Açık Görev', kind: 'count' },
  { key: 'highRiskCustomerCount', label: () => 'Yüksek Riskli Müşteri', kind: 'count' },
  { key: 'averageRiskScore', label: () => 'Ortalama Risk Skoru', kind: 'score' },
];

// Turkish formatting: 405.700,00 ₺ · 1.234 · %62,5 · 42,5
export const formatKpi = (def: KpiDef, figures: DashboardKpiFigures): string => {
  const value = figures[def.key];
  switch (def.kind) {
    case 'money':
      return formatDashboardAmount(String(value));
    case 'bps':
      return formatBps(value as number | null);
    case 'score':
      return formatDecimal(Number(value));
    case 'count':
      return formatCount(Number(value));
  }
};
