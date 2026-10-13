'use client';

import type { FileStatusInput, RiskLevelInput } from '@alacak-takip/shared';
import { useQuery } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import { useRouter, useSearchParams } from 'next/navigation';
import { useMemo } from 'react';

import { DashboardFiltersBar } from './_components/dashboard-filters';
import { ExecutiveSummary } from './_components/executive/executive-summary';
import { FrontDeskPanel } from './_components/front-desk/front-desk-panel';
import { KpiCard } from './_components/kpi-card';
import { getDashboard } from '@/lib/dashboard-api';
import { formatDashboardAmount } from '@/lib/dashboard-money';
import { formatCount, formatDecimal } from '@/lib/money-format';
import type { DashboardFilters, DashboardKpis } from '@/lib/dashboard-types';
import { getApiErrorMessage } from '@/lib/errors';
import { useRealtimeDashboard } from '@/lib/socket';
import { useAuthStore } from '@/store/auth.store';

type KpiDef = { key: keyof DashboardKpis; label: string; kind: 'money' | 'count' | 'score' };

// The repository's actual eleven fields (packages/api/src/repositories/sql/
// reports.repository.ts's DashboardKpis) — §16 calls this "10 indicators",
// the real query returns one more; the grid follows what the endpoint
// returns.
const KPI_DEFS: KpiDef[] = [
  { key: 'totalOutstandingBalance', label: 'Toplam Açık Alacak', kind: 'money' },
  { key: 'totalOverdueAmount', label: 'Toplam Gecikmiş Alacak', kind: 'money' },
  { key: 'totalCollectedToday', label: 'Bugün Tahsil Edilen', kind: 'money' },
  { key: 'totalCollectedInPeriod', label: 'Dönem İçi Tahsilat', kind: 'money' },
  { key: 'totalFileCount', label: 'Toplam Dosya Sayısı', kind: 'count' },
  { key: 'activeFileCount', label: 'Aktif Dosya Sayısı', kind: 'count' },
  { key: 'overdueFileCount', label: 'Gecikmiş Dosya Sayısı', kind: 'count' },
  { key: 'openTaskCount', label: 'Açık Görev Sayısı', kind: 'count' },
  { key: 'pendingPromiseCount', label: 'Bekleyen Ödeme Sözü', kind: 'count' },
  { key: 'highRiskCustomerCount', label: 'Yüksek Riskli Müşteri Sayısı', kind: 'count' },
  { key: 'averageRiskScore', label: 'Ortalama Risk Skoru', kind: 'score' },
];

// Turkish formatting for every KPI: 405.700,00 ₺ · 1.234 · 42,5
const formatKpi = (def: KpiDef, kpis: DashboardKpis): string => {
  const value = kpis[def.key];
  if (def.kind === 'money') return formatDashboardAmount(String(value));
  if (def.kind === 'score') return formatDecimal(Number(value));
  return formatCount(Number(value));
};

const filtersFromSearchParams = (params: URLSearchParams): DashboardFilters => {
  const branchId = params.get('branchId');
  const staffId = params.get('staffId');
  const dateFrom = params.get('dateFrom');
  const dateTo = params.get('dateTo');
  const riskLevel = params.get('riskLevel');
  const fileStatus = params.get('fileStatus');

  return {
    ...(branchId ? { branchId } : {}),
    ...(staffId ? { staffId } : {}),
    ...(dateFrom ? { dateFrom } : {}),
    ...(dateTo ? { dateTo } : {}),
    ...(riskLevel ? { riskLevel: riskLevel as RiskLevelInput } : {}),
    ...(fileStatus ? { fileStatus: fileStatus as FileStatusInput } : {}),
  };
};

export default function DashboardPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const user = useAuthStore((s) => s.user);

  const filters = useMemo(() => filtersFromSearchParams(searchParams), [searchParams]);

  const updateFilter = (patch: Partial<Record<keyof DashboardFilters, string>>): void => {
    const params = new URLSearchParams(searchParams.toString());
    for (const [key, value] of Object.entries(patch)) {
      if (value) {
        params.set(key, value);
      } else {
        params.delete(key);
      }
    }
    router.replace(params.size > 0 ? `?${params.toString()}` : '?', { scroll: false });
  };

  const query = useQuery({
    queryKey: ['dashboard', filters],
    queryFn: () => getDashboard(filters),
  });

  // §21: joins branch:{branchId} and refetches on dashboard:invalidate —
  // this is what keeps the KPIs live without the 60s cache TTL (§16) being
  // felt by anyone watching the screen. Passing filters.branchId lets
  // ACCOUNTING/GENERAL_MANAGER follow whichever branch they've actually
  // filtered to instead of always their own.
  useRealtimeDashboard(filters.branchId);

  if (!user) {
    return null;
  }

  const isForbidden = isAxiosError(query.error) && query.error.response?.status === 403;
  // The owner / general manager and accounting (every branch) and a branch
  // manager (their own branch — the API scopes it) get the visual summary
  // first; the detailed indicators stay underneath.
  const isExecutive = user.role === 'GENERAL_MANAGER' || user.role === 'ACCOUNTING' || user.role === 'BRANCH_MANAGER';

  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-xl font-semibold text-slate-900">Gösterge Paneli</h1>

      {/* Banko Ekranı: branch personnel's daily lists — an agent's own
          patients first thing; a branch manager's whole branch after the
          summary. Scope is the API's (§13.1), not a filter here. */}
      {user.role === 'COLLECTION_AGENT' && <FrontDeskPanel scope="own" />}

      {isExecutive && (
        <>
          <ExecutiveSummary dateFrom={filters.dateFrom} dateTo={filters.dateTo} />
          {user.role === 'BRANCH_MANAGER' && <FrontDeskPanel scope="branch" />}
          <h2 className="mt-4 border-t border-slate-200 pt-6 text-lg font-semibold text-slate-900">Detaylı Göstergeler</h2>
        </>
      )}

      <DashboardFiltersBar role={user.role} filters={filters} onChange={updateFilter} />

      {query.isPending && <p className="text-sm text-slate-500">Yükleniyor…</p>}

      {query.isError && isForbidden && (
        <p className="text-sm text-slate-500">Bu rol için gösterge paneli verisine erişim bulunmuyor.</p>
      )}

      {query.isError && !isForbidden && (
        <p role="alert" className="text-sm text-red-600">
          {getApiErrorMessage(query.error, 'Gösterge paneli verileri yüklenemedi.')}
        </p>
      )}

      {query.isSuccess && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {KPI_DEFS.map((def) => (
            <KpiCard
              key={def.key}
              label={def.label}
              value={formatKpi(def, query.data)}
            />
          ))}
        </div>
      )}
    </div>
  );
}
