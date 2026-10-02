'use client';

import { BranchSelect } from './lookup-selects';
import { useBranchOptions } from '@/lib/lookup-api';
import type { ListFilterParams } from '@/lib/list-filters';
import { useAuthStore } from '@/store/auth.store';

const GLOBAL_ROLES = new Set(['ACCOUNTING', 'GENERAL_MANAGER', 'SYSTEM_ADMIN']);

type Props = {
  idPrefix: string;
  filters: ListFilterParams;
  onChange: (patch: Partial<Record<keyof ListFilterParams, string>>) => void;
  dateLabel: string; // what the dates filter on, e.g. "Ödeme tarihi"
};

// Şube / Başlangıç / Bitiş, placed inside a list page's own filter bar.
// The branch select appears only where it can change something: for the
// all-branch roles, or when the caller can see more than one branch.
export function ListFilterFields({ idPrefix, filters, onChange, dateLabel }: Props) {
  const role = useAuthStore((s) => s.user?.role);
  const branches = useBranchOptions();
  const showBranch = (role !== undefined && GLOBAL_ROLES.has(role)) || (branches.data?.length ?? 0) > 1;
  const inputCls = 'rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm';

  return (
    <>
      {showBranch && (
        <label className="flex flex-col gap-1 text-sm" htmlFor={`${idPrefix}-branch`}>
          <span className="text-slate-600">Şube</span>
          <BranchSelect id={`${idPrefix}-branch`} value={filters.branchId ?? ''} onChange={(branchId) => onChange({ branchId })} />
        </label>
      )}
      <fieldset className="flex items-end gap-2">
        <legend className="sr-only">{dateLabel}</legend>
        <label className="flex flex-col gap-1 text-sm" htmlFor={`${idPrefix}-from`}>
          <span className="text-slate-600">Başlangıç</span>
          <input
            id={`${idPrefix}-from`}
            type="date"
            value={filters.dateFrom ?? ''}
            max={filters.dateTo}
            onChange={(e) => onChange({ dateFrom: e.target.value })}
            className={inputCls}
            title={dateLabel}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm" htmlFor={`${idPrefix}-to`}>
          <span className="text-slate-600">Bitiş</span>
          <input
            id={`${idPrefix}-to`}
            type="date"
            value={filters.dateTo ?? ''}
            min={filters.dateFrom}
            onChange={(e) => onChange({ dateTo: e.target.value })}
            className={inputCls}
            title={dateLabel}
          />
        </label>
      </fieldset>
    </>
  );
}

// Shown under the bar when the user picks an end date before the start date.
export function DateRangeError() {
  return (
    <p role="alert" className="text-sm text-red-600">
      Başlangıç tarihi bitiş tarihinden sonra olamaz.
    </p>
  );
}
