'use client';

import type { UseFormRegisterReturn } from 'react-hook-form';

import { useBranchOptions, useStaffOptions } from '@/lib/lookup-api';

// Branch + responsible-staff pickers by name (value = id) for customer and
// file forms. The server allows only an active agent or branch manager of
// the record's own branch (assignee.util.ts); the staff list follows the
// chosen branch. Rendered only once both name lists have loaded: a native
// <select> takes its registered default at mount, before which the option
// would not exist and the form would show (and submit) the wrong value.
type AssignmentFieldsProps = {
  branch: UseFormRegisterReturn;
  assignee: UseFormRegisterReturn;
  selectedBranchId: string;
  // Called after the branch changes — the caller clears the assignee.
  onBranchChanged: () => void;
  // Agents and branch managers work in their own branch only.
  lockedBranchId?: string | null | undefined;
  // Shown, not editable — a role that may not change the assignee
  // (REASSIGN_CUSTOMER: Muhasebe). Disabled fields are not submitted, so
  // the record's branch and assignee are left as they are.
  readOnly?: boolean | undefined;
  // Edit form: keep today's assignee visible even if they are no longer in
  // the list (deactivated, moved), so saving never silently changes it.
  currentAssigneeId?: string | null | undefined;
  // Offer "no one" (create form). On edit an empty choice means "unchanged".
  allowUnassigned: boolean;
  branchError?: string | undefined;
  assigneeError?: string | undefined;
};

const fieldClass =
  'mt-1 block w-full rounded-md border border-slate-300 bg-white px-3 py-2 shadow-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500';

export function AssignmentFields({
  branch,
  assignee,
  selectedBranchId,
  onBranchChanged,
  lockedBranchId,
  readOnly,
  currentAssigneeId,
  allowUnassigned,
  branchError,
  assigneeError,
}: AssignmentFieldsProps) {
  const branches = useBranchOptions();
  const staff = useStaffOptions();

  if (branches.isError || staff.isError) {
    return (
      <p role="alert" className="text-sm text-red-600">
        Şube ve personel listesi yüklenemedi. Sayfayı yenileyip tekrar deneyin.
      </p>
    );
  }
  if (!branches.isSuccess || !staff.isSuccess) {
    return <p className="text-sm text-slate-500">Şube ve personel listesi yükleniyor…</p>;
  }

  const branchOptions = branches.data.filter((b) => (lockedBranchId ? b.id === lockedBranchId : b.isActive || b.id === selectedBranchId));
  const staffOptions = staff.data.filter((s) => s.isActive && s.branchId === selectedBranchId);
  const keepCurrent = currentAssigneeId && !staffOptions.some((s) => s.id === currentAssigneeId);
  const currentName = currentAssigneeId ? staff.data.find((s) => s.id === currentAssigneeId)?.fullName : undefined;

  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <div>
        <label htmlFor="branchId" className="block text-sm font-medium text-slate-700">
          Şube
        </label>
        <select
          id="branchId"
          className={`${fieldClass} ${lockedBranchId || readOnly ? 'bg-slate-100 text-slate-500' : ''}`}
          {...branch}
          disabled={readOnly}
          onChange={(e) => {
            void branch.onChange(e);
            onBranchChanged();
          }}
        >
          {!lockedBranchId && <option value="">Şube seçin</option>}
          {branchOptions.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
              {b.isActive ? '' : ' (kapalı)'}
            </option>
          ))}
        </select>
        {branchError && <p className="mt-1 text-sm text-red-600">{branchError}</p>}
      </div>
      <div>
        <label htmlFor="assignedUserId" className="block text-sm font-medium text-slate-700">
          Sorumlu Personel
        </label>
        <select id="assignedUserId" className={`${fieldClass} ${readOnly ? 'bg-slate-100 text-slate-500' : ''}`} {...assignee} disabled={readOnly}>
          {(allowUnassigned || !currentAssigneeId) && <option value="">{allowUnassigned ? 'Atanmamış' : 'Seçin'}</option>}
          {keepCurrent && <option value={currentAssigneeId}>{currentName ?? 'Mevcut atama'} (mevcut — listede yok)</option>}
          {staffOptions.map((s) => (
            <option key={s.id} value={s.id}>
              {s.fullName}
              {s.role === 'BRANCH_MANAGER' ? ' — Şube Müdürü' : ''}
            </option>
          ))}
        </select>
        {assigneeError && <p className="mt-1 text-sm text-red-600">{assigneeError}</p>}
      </div>
    </div>
  );
}
