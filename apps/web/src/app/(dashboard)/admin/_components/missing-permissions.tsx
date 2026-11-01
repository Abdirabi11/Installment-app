'use client';

import type { PermissionInput } from '@alacak-takip/shared';

import { ReasonAction } from '../../_components/reason-action';
import { ADMIN_ERROR_MESSAGES, PERMISSION_LABELS } from './labels';

import { grantMissingPermissions } from '@/lib/admin-api';
import type { AdminUser, GrantMissingPermissionsResult } from '@/lib/admin-types';

const labelList = (permissions: readonly PermissionInput[]): string => permissions.map((p) => PERMISSION_LABELS[p].label).join(', ');

// Client decision (2026-10): ACCOUNTING and GENERAL_MANAGER hold every
// special permission their role is eligible for by default. A user who
// lacks any (never granted, or expired) is flagged here; the server computes
// the list (AdminUser.missingPermissions), so only roles with eligible
// permissions are ever flagged.
export function MissingPermissionsBadge({ user }: { user: AdminUser }) {
  if (user.missingPermissions.length === 0) return null;
  return (
    <span
      title={`Eksik: ${labelList(user.missingPermissions)}`}
      className="whitespace-nowrap rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800"
    >
      Eksik yetki ({user.missingPermissions.length})
    </span>
  );
}

type GrantMissingActionProps = {
  user: AdminUser;
  isSelf: boolean;
  onSuccess: (result: GrantMissingPermissionsResult) => void;
  compact?: boolean;
};

// "Eksik yetkileri ver": one click (plus the stated reason every admin write
// needs) grants everything listed in the badge, each audited as a grant.
export function GrantMissingAction({ user, isSelf, onSuccess, compact = false }: GrantMissingActionProps) {
  if (user.missingPermissions.length === 0) return null;
  const blocked = isSelf ? 'Kendi yetkilerinizi değiştiremezsiniz.' : !user.isActive ? 'Pasif kullanıcıya yetki verilemez.' : undefined;
  return (
    <ReasonAction
      label="Eksik yetkileri ver"
      title="Eksik yetkileri ver"
      description={
        <>
          {user.fullName} kullanıcısına rolünün varsayılan yetkileri verilecek: <strong>{labelList(user.missingPermissions)}</strong>.
          Her biri ayrı ayrı denetim kaydına yazılır; daha sonra tek tek geri alınabilir.
        </>
      }
      confirmLabel="Yetkileri Ver"
      disabled={blocked !== undefined}
      {...(blocked !== undefined ? { disabledReason: blocked } : {})}
      requirePassword
      run={(reason, key, confirmPassword) => grantMissingPermissions(user.id, reason, key, confirmPassword)}
      onSuccess={onSuccess}
      errorMessages={ADMIN_ERROR_MESSAGES}
      {...(compact
        ? {
            triggerClassName:
              'rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-900 hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-50',
          }
        : {})}
    />
  );
}

// "Bu rolün tüm özel yetkilerini ver" — shown on create and on a role
// change when the chosen role has special permissions. Ticked by default.
export function RoleDefaultsCheckbox({
  permissions,
  checked,
  onChange,
  id,
}: {
  permissions: readonly PermissionInput[];
  checked: boolean;
  onChange: (checked: boolean) => void;
  id: string;
}) {
  if (permissions.length === 0) return null;
  return (
    <div className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm">
      <label htmlFor={id} className="flex items-start gap-2">
        <input id={id} type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="mt-0.5" />
        <span>
          <span className="font-medium text-slate-800">Bu rolün tüm özel yetkilerini ver</span>
          <span className="mt-0.5 block text-xs text-slate-500">{labelList(permissions)}</span>
        </span>
      </label>
    </div>
  );
}
