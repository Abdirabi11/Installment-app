'use client';

import { fileStatusSchema, riskLevelSchema, type FileStatusInput, type RiskLevelInput } from '@alacak-takip/shared';

import { BranchSelect, StaffSelect } from './filters/lookup-selects';

import type { Role } from '@/lib/auth-types';
import type { DashboardFilters } from '@/lib/dashboard-types';

const FILE_STATUS_LABELS: Record<FileStatusInput, string> = {
  DRAFT: 'Taslak',
  ACTIVE: 'Aktif',
  COMPLETED: 'Tamamlandı',
  WRITTEN_OFF: 'Silindi',
  CANCELLED: 'İptal',
};

const RISK_LEVEL_LABELS: Record<RiskLevelInput, string> = {
  LOW: 'Düşük',
  MEDIUM: 'Orta',
  HIGH: 'Yüksek',
  VERY_HIGH: 'Çok Yüksek',
};

type DashboardFiltersBarProps = {
  role: Role;
  filters: DashboardFilters;
  // One patch per user action; value === '' means "clear this filter". The
  // page owns the DashboardFilters object and turns the patch into URL
  // search params in a single update (two separate updates in one tick
  // would each start from the same stale URL, and the second would win).
  onChange: (patch: Partial<Record<keyof DashboardFilters, string>>) => void;
};

// §16's "6 filters": branchId/staffId/dateFrom/dateTo/riskLevel/fileStatus
// (dashboardFilterSchema, packages/shared) — there is no seventh
// "receivable type" filter on this endpoint, so none is offered here.
// Branch and Staff are shown only for the roles resolveBranchStaffScope
// (packages/api/src/security/scope.ts) actually honors them for — an
// agent's branch/staff are forced to their own regardless of what's sent,
// and a branch manager's branch is forced too, so a control that couldn't
// change anything isn't shown. Both are dropdowns of names from
// /lookups/branches and /lookups/staff (value = the id).
export function DashboardFiltersBar({ role, filters, onChange }: DashboardFiltersBarProps) {
  const canFilterByBranch = role === 'ACCOUNTING' || role === 'GENERAL_MANAGER';
  const canFilterByStaff = canFilterByBranch || role === 'BRANCH_MANAGER';

  return (
    <div className="flex flex-wrap items-end gap-4 rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
      <label className="flex flex-col gap-1 text-sm">
        <span className="text-slate-600">Başlangıç Tarihi</span>
        <input
          type="date"
          value={filters.dateFrom ?? ''}
          onChange={(e) => onChange({ dateFrom: e.target.value })}
          className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
        />
      </label>

      <label className="flex flex-col gap-1 text-sm">
        <span className="text-slate-600">Bitiş Tarihi</span>
        <input
          type="date"
          value={filters.dateTo ?? ''}
          onChange={(e) => onChange({ dateTo: e.target.value })}
          className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
        />
      </label>

      {canFilterByBranch && (
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-slate-600">Şube</span>
          <BranchSelect
            value={filters.branchId ?? ''}
            // A staff member picked under another branch no longer fits.
            onChange={(id) => onChange({ branchId: id, staffId: '' })}
          />
        </label>
      )}

      {canFilterByStaff && (
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-slate-600">Personel</span>
          <StaffSelect value={filters.staffId ?? ''} onChange={(id) => onChange({ staffId: id })} branchId={filters.branchId} />
        </label>
      )}

      <label className="flex flex-col gap-1 text-sm">
        <span className="text-slate-600">Borç Durumu</span>
        <select
          value={filters.fileStatus ?? ''}
          onChange={(e) => onChange({ fileStatus: e.target.value })}
          className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
        >
          <option value="">Tümü</option>
          {fileStatusSchema.options.map((status) => (
            <option key={status} value={status}>
              {FILE_STATUS_LABELS[status]}
            </option>
          ))}
        </select>
      </label>

      <label className="flex flex-col gap-1 text-sm">
        <span className="text-slate-600">Risk Seviyesi</span>
        <select
          value={filters.riskLevel ?? ''}
          onChange={(e) => onChange({ riskLevel: e.target.value })}
          className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
        >
          <option value="">Tümü</option>
          {riskLevelSchema.options.map((level) => (
            <option key={level} value={level}>
              {RISK_LEVEL_LABELS[level]}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}
