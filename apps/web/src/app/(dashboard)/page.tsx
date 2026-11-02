'use client';

import { istanbulIsoDay, type FileStatusInput, type RiskLevelInput } from '@alacak-takip/shared';
import { useQuery } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';

import { DashboardFiltersBar } from './_components/dashboard-filters';
import { ExecutiveSummary } from './_components/executive/executive-summary';
import { FrontDeskPanel } from './_components/front-desk/front-desk-panel';
import { KpiCard, KpiCompareCard } from './_components/kpi-card';
import { ViewSwitch } from './_components/view-switch';
import { getDashboard } from '@/lib/dashboard-api';
import { formatKpi, KPI_DEFS, type KpiContext } from '@/lib/dashboard-kpis';
import type { DashboardFilters } from '@/lib/dashboard-types';
import { readStoredView, resolveView, storeView, viewReceivableType, withView, type DashboardView } from '@/lib/dashboard-view';
import { getApiErrorMessage } from '@/lib/errors';
import { homePathFor } from '@/lib/home-path';
import { useRealtimeDashboard } from '@/lib/socket';
import { useAuthStore } from '@/store/auth.store';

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
  // §34 Sistem Yöneticisi has no financial data: no dashboard request, no
  // socket, straight to their home (each 403 would log PERMISSION_DENIED).
  const isSystemAdmin = user?.role === 'SYSTEM_ADMIN';
  useEffect(() => {
    if (isSystemAdmin) router.replace(homePathFor(user?.role));
  }, [isSystemAdmin, user?.role, router]);

  // §4 ALACAK TÜRÜ view: ?type= (links, back button), else the one this
  // browser used last, else Birleşik.
  const [stored, setStored] = useState<string | null>(null);
  useEffect(() => setStored(readStoredView()), []);
  const view = resolveView(searchParams.get('type'), stored);
  useEffect(() => {
    // Put a remembered view into the URL, so what is shown can be shared.
    if (!isSystemAdmin && searchParams.get('type') === null && stored !== null && view !== 'ALL') router.replace(withView(searchParams.toString(), view), { scroll: false });
  }, [isSystemAdmin, searchParams, stored, view, router]);
  const changeView = (next: DashboardView): void => {
    storeView(next);
    setStored(next);
    router.push(withView(searchParams.toString(), next), { scroll: false });
  };

  const baseFilters = useMemo(() => filtersFromSearchParams(searchParams), [searchParams]);
  const receivableType = viewReceivableType(view);
  const filters: DashboardFilters = useMemo(() => ({ ...baseFilters, ...(receivableType ? { receivableType } : {}) }), [baseFilters, receivableType]);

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

  const today = istanbulIsoDay(new Date());
  const kpiContext: KpiContext = {
    dateFrom: filters.dateFrom ?? `${today.slice(0, 8)}01`,
    dateTo: filters.dateTo ?? today,
    today,
    periodWord: filters.dateFrom || filters.dateTo ? 'Dönem' : 'Bu Ay',
    branchId: filters.branchId,
    staffId: filters.staffId,
  };

  const query = useQuery({
    queryKey: ['dashboard', filters],
    queryFn: () => getDashboard(filters),
    enabled: !!user && !isSystemAdmin,
  });

  // §21: joins branch:{branchId} and refetches on dashboard:invalidate —
  // this is what keeps the KPIs live without the 60s cache TTL (§16) being
  // felt by anyone watching the screen. Passing filters.branchId lets
  // ACCOUNTING/GENERAL_MANAGER follow whichever branch they've actually
  // filtered to instead of always their own.
  useRealtimeDashboard(filters.branchId, !isSystemAdmin);

  if (!user) {
    return null;
  }
  if (isSystemAdmin) {
    return null;
  }

  const isForbidden = isAxiosError(query.error) && query.error.response?.status === 403;
  // The owner / general manager and accounting (every branch) and a branch
  // manager (their own branch — the API scopes it) get the visual summary
  // first; the detailed indicators stay underneath.
  const isExecutive = user.role === 'GENERAL_MANAGER' || user.role === 'ACCOUNTING' || user.role === 'BRANCH_MANAGER';

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold text-slate-900">Gösterge Paneli</h1>
        <ViewSwitch view={view} onChange={changeView} />
      </div>

      {/* Banko Ekranı: branch personnel's daily lists — an agent's own
          patients first thing; a branch manager's whole branch after the
          summary. Scope is the API's (§13.1), not a filter here. */}
      {user.role === 'COLLECTION_AGENT' && <FrontDeskPanel scope="own" />}

      {isExecutive && (
        <>
          <ExecutiveSummary dateFrom={filters.dateFrom} dateTo={filters.dateTo} view={view} />
          {user.role === 'BRANCH_MANAGER' && <FrontDeskPanel scope="branch" />}
          {/* §34 Muhasebe "Tahsilat kontrolü": every branch — where its
              08:30 "Bugün vadesi gelen" digest links (/#banko). */}
          {user.role === 'ACCOUNTING' && <FrontDeskPanel scope="all" />}
          <h2 className="mt-4 border-t border-slate-200 pt-6 text-lg font-semibold text-slate-900">Detaylı Göstergeler</h2>
        </>
      )}

      <DashboardFiltersBar role={user.role} filters={filters} onChange={updateFilter} view={view} onViewChange={changeView} />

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
          {KPI_DEFS.map((def) =>
            view === 'COMPARE' ? (
              <KpiCompareCard
                key={def.key}
                label={def.label(kpiContext)}
                values={{ TEDAVI: formatKpi(def, query.data.byType.TEDAVI), ORTODONTI: formatKpi(def, query.data.byType.ORTODONTI) }}
                total={formatKpi(def, query.data)}
                hrefs={def.href ? { TEDAVI: def.href(kpiContext, 'TEDAVI'), ORTODONTI: def.href(kpiContext, 'ORTODONTI') } : {}}
              />
            ) : (
              <KpiCard key={def.key} label={def.label(kpiContext)} value={formatKpi(def, query.data)} href={def.href?.(kpiContext, receivableType)} />
            ),
          )}
        </div>
      )}
      {query.isSuccess && view === 'COMPARE' && (
        <p className="text-xs text-slate-500">
          Tutarlar ve dosya sayıları iki türde toplama eşittir. Müşteri bazlı göstergelerde (gecikmedeki müşteri, risk) iki türde dosyası olan müşteri her iki tarafta
          sayılır; dosyasız alınan ödeme sözleri yalnızca toplamda görünür.
        </p>
      )}
    </div>
  );
}
