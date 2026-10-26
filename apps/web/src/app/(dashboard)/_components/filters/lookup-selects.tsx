'use client';

import { useBranchOptions, useStaffOptions } from '@/lib/lookup-api';

const selectCls = 'min-w-48 rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm disabled:bg-slate-50 disabled:text-slate-400';

type SelectProps = { value: string; onChange: (id: string) => void; id?: string };

// Branch filter by name (value = branch id). "" = all branches.
export function BranchSelect({ value, onChange, id }: SelectProps) {
  const branches = useBranchOptions();
  return (
    <select id={id} value={value} onChange={(e) => onChange(e.target.value)} disabled={!branches.isSuccess} className={selectCls}>
      <option value="">{branches.isPending ? 'Yükleniyor…' : 'Tüm şubeler'}</option>
      {(branches.data ?? []).map((b) => (
        <option key={b.id} value={b.id}>
          {b.name}
          {b.isActive ? '' : ' (kapalı)'}
        </option>
      ))}
    </select>
  );
}

// Staff filter by name (value = user id), narrowed to the chosen branch.
// Deactivated staff stay selectable — their past work is in the reports.
export function StaffSelect({ value, onChange, branchId, id }: SelectProps & { branchId?: string | undefined }) {
  const staff = useStaffOptions();
  const options = (staff.data ?? []).filter((s) => !branchId || s.branchId === branchId);
  const byBranchLabel = branchId ? 'Şubedeki tüm personel' : 'Tüm personel';
  return (
    <select id={id} value={value} onChange={(e) => onChange(e.target.value)} disabled={!staff.isSuccess} className={selectCls}>
      <option value="">{staff.isPending ? 'Yükleniyor…' : byBranchLabel}</option>
      {options.map((s) => (
        <option key={s.id} value={s.id}>
          {s.fullName}
          {s.role === 'BRANCH_MANAGER' ? ' — Şube Müdürü' : ''}
          {s.isActive ? '' : ' (pasif)'}
        </option>
      ))}
    </select>
  );
}
