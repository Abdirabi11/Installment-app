'use client';

import type { FileStatusInput, RiskLevelInput } from '@alacak-takip/shared';
import { useQuery } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import { useRouter, useSearchParams } from 'next/navigation';
import { useMemo } from 'react';

import { DashboardFiltersBar } from './_components/dashboard-filters';
import { KpiCard } from './_components/kpi-card';
import { getDashboard } from '@/lib/dashboard-api';
import { formatDashboardAmount } from '@/lib/dashboard-money';
import type { DashboardFilters, DashboardKpis } from '@/lib/dashboard-types';
import { getApiErrorMessage } from '@/lib/errors';
import { useRealtimeDashboard } from '@/lib/socket';
import { useAuthStore } from '@/store/auth.store';

type KpiDef = { key: keyof DashboardKpis; label: string; money?: true };

// The repository's actual eleven fields (packages/api/src/repositories/sql/
// reports.repository.ts's DashboardKpis) — §16 calls this "10 indicators",
// the real query returns one more; the grid follows what the endpoint
// returns.
const KPI_DEFS: KpiDef[] = [
  { key: 'totalOutstandingBalance', label: 'Toplam Açık Alacak', money: true },
  { key: 'totalOverdueAmount', label: 'Toplam Gecikmiş Alacak', money: true },
  { key: 'totalCollectedToday', label: 'Bugün Tahsil Edilen', money: true },
  { key: 'totalCollectedInPeriod', label: 'Dönem İçi Tahsilat', money: true },
  { key: 'totalFileCount', label: 'Toplam Dosya Sayısı' },
  { key: 'activeFileCount', label: 'Aktif Dosya Sayısı' },
  { key: 'overdueFileCount', label: 'Gecikmiş Dosya Sayısı' },
  { key: 'openTaskCount', label: 'Açık Görev Sayısı' },
  { key: 'pendingPromiseCount', label: 'Bekleyen Ödeme Sözü' },
  { key: 'highRiskCustomerCount', label: 'Yüksek Riskli Müşteri Sayısı' },
  { key: 'averageRiskScore', label: 'Ortalama Risk Skoru' },
];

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

  const updateFilter = (key: keyof DashboardFilters, value: string): void => {
    const params = new URLSearchParams(searchParams.toString());
    if (value) {
      params.set(key, value);
    } else {
      params.delete(key);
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

  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-xl font-semibold text-slate-900">Dashboard</h1>

      <DashboardFiltersBar role={user.role} filters={filters} onChange={updateFilter} />

      {query.isPending && <p className="text-sm text-slate-500">Yükleniyor…</p>}

      {query.isError && isForbidden && (
        <p className="text-sm text-slate-500">Bu rol için dashboard verisine erişim bulunmuyor.</p>
      )}

      {query.isError && !isForbidden && (
        <p role="alert" className="text-sm text-red-600">
          {getApiErrorMessage(query.error, 'Dashboard verileri yüklenemedi.')}
        </p>
      )}

      {query.isSuccess && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {KPI_DEFS.map((def) => (
            <KpiCard
              key={def.key}
              label={def.label}
              value={def.money ? formatDashboardAmount(query.data[def.key] as string) : String(query.data[def.key])}
            />
          ))}
        </div>
      )}
    </div>
  );
}
