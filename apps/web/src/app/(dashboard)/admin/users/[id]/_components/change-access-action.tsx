'use client';

import {
  PERMISSION_ELIGIBLE_ROLES,
  changeUserAccessSchema,
  isBranchScopedRole,
  defaultPermissionsForRole,
  roleSchema,
  type ChangeUserAccessInput,
  type RoleInput,
} from '@alacak-takip/shared';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';

import { DialogShell } from '../../../../_components/dialog-shell';
import { isConfirmationCancelled, useConfirmationStep } from '../../../../_components/confirm-action-dialog';
import { ADMIN_ERROR_MESSAGES, PERMISSION_LABELS, ROLE_LABELS } from '../../../_components/labels';
import { RoleDefaultsCheckbox } from '../../../_components/missing-permissions';
import { changeUserAccess } from '@/lib/admin-api';
import type { AdminBranch, AdminUser, ChangeUserAccessResult } from '@/lib/admin-types';
import { describeApiError } from '@/lib/errors';
import { useIdempotencyKey } from '@/lib/idempotency';

type Props = {
  user: AdminUser;
  branches: AdminBranch[];
  disabled: boolean;
  disabledReason?: string;
  onSuccess: (result: ChangeUserAccessResult) => void;
};

// "Rol / Şube Değiştir": what the account may see and do (§13.1), so it is
// MANAGE_USER_SECURITY like permission grants. The server ends all of
// the user's sessions, revokes permissions the new role may not hold, and
// refuses while the user still holds open work the change would strand.
export function ChangeAccessAction({ user, branches, disabled, disabledReason, onSuccess }: Props) {
  const [open, setOpen] = useState(false);
  const [role, setRole] = useState<RoleInput>(user.role);
  const [branchId, setBranchId] = useState(user.branchId ?? '');
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  // Client decision (2026-10): ticked by default.
  const [grantDefaults, setGrantDefaults] = useState(true);
  const { key, renew } = useIdempotencyKey();
  // High-risk admin action: the last step asks for the admin's own password.
  const { confirm, dialog: confirmationDialog } = useConfirmationStep();

  const branchScoped = isBranchScopedRole(role);
  const rolePermissions = defaultPermissionsForRole(role);
  const parsed = changeUserAccessSchema.safeParse({
    role,
    branchId: branchScoped ? branchId || undefined : null,
    reason,
    ...(grantDefaults && rolePermissions.length > 0 ? { grantRoleDefaults: true } : {}),
  });
  const unchanged = role === user.role && (branchScoped ? branchId : null) === user.branchId;
  const activeBranches = branches.filter((b) => b.isActive || b.id === user.branchId);
  const branchError = touched && branchScoped && !branchId ? 'Bu rol için şube seçin.' : null;
  const reasonError = touched && reason.trim().length < 3 ? 'Gerekçe en az 3 karakter olmalıdır.' : null;

  const mutation = useMutation({
    mutationFn: (input: ChangeUserAccessInput) =>
      confirm({
        title: 'Rol / şube değişikliğini onayla',
        summary: `${user.fullName}: ${ROLE_LABELS[user.role]} → ${ROLE_LABELS[input.role]}. Kullanıcının tüm oturumları kapatılır.`,
        requirePassword: true,
        run: (confirmPassword) => changeUserAccess(user.id, input, key, confirmPassword),
      }),
    onSuccess: (result) => {
      renew();
      setOpen(false);
      setReason('');
      setTouched(false);
      onSuccess(result);
    },
  });

  const fieldCls = (error: string | null): string =>
    `rounded-md border px-3 py-2 shadow-sm focus:outline-none focus:ring-1 ${
      error ? 'border-red-400 focus:ring-red-400' : 'border-slate-300 focus:border-slate-500 focus:ring-slate-500'
    }`;

  // Grants the new role cannot hold — the server revokes exactly these.
  const lost = user.permissions.filter((p) => role !== user.role && !PERMISSION_ELIGIBLE_ROLES[p.permission].includes(role));
  // ...and those it would gain with the box ticked (not held, or expired).
  const now = new Date();
  const gained = rolePermissions.filter(
    (permission) => !user.permissions.some((p) => p.permission === permission && (p.expiresAt === null || new Date(p.expiresAt) > now)),
  );

  return (
    <>
      <button
        type="button"
        disabled={disabled}
        title={disabled ? disabledReason : undefined}
        onClick={() => {
          mutation.reset();
          setRole(user.role);
          setBranchId(user.branchId ?? '');
          setGrantDefaults(true);
          setOpen(true);
        }}
        className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
      >
        Rol / Şube Değiştir
      </button>

      {open && (
        <DialogShell title="Rol ve şube değiştir" subtitle={`${user.fullName} · ${user.email}`}>
          <form
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              setTouched(true);
              if (parsed.success && !unchanged) mutation.mutate(parsed.data);
            }}
            className="flex flex-col gap-3"
          >
            <label className="flex flex-col gap-1 text-sm" htmlFor="access-role">
              <span className="text-slate-700">Rol</span>
              <select
                id="access-role"
                value={role}
                onChange={(e) => {
                  const next = e.target.value as RoleInput;
                  setRole(next);
                  if (!isBranchScopedRole(next)) setBranchId('');
                  else if (!branchId) setBranchId(user.branchId ?? '');
                }}
                className={fieldCls(null)}
              >
                {roleSchema.options.map((r) => (
                  <option key={r} value={r}>
                    {ROLE_LABELS[r]}
                  </option>
                ))}
              </select>
            </label>

            {branchScoped && (
              <label className="flex flex-col gap-1 text-sm" htmlFor="access-branch">
                <span className="text-slate-700">Şube</span>
                <select
                  id="access-branch"
                  value={branchId}
                  onChange={(e) => setBranchId(e.target.value)}
                  aria-invalid={branchError !== null}
                  className={fieldCls(branchError)}
                >
                  <option value="">Şube seçin…</option>
                  {activeBranches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.code} — {b.name}
                    </option>
                  ))}
                </select>
                {branchError && <span className="text-xs text-red-600">{branchError}</span>}
              </label>
            )}

            {role !== user.role && (
              <RoleDefaultsCheckbox id="access-grant-defaults" permissions={rolePermissions} checked={grantDefaults} onChange={setGrantDefaults} />
            )}

            <label className="flex flex-col gap-1 text-sm" htmlFor="access-reason">
              <span className="text-slate-700">Gerekçe (denetim kaydına yazılır)</span>
              <textarea
                id="access-reason"
                rows={2}
                value={reason}
                maxLength={500}
                onChange={(e) => setReason(e.target.value)}
                onBlur={() => setTouched(true)}
                aria-invalid={reasonError !== null}
                className={fieldCls(reasonError)}
              />
              {reasonError && <span className="text-xs text-red-600">{reasonError}</span>}
            </label>

            {!unchanged && (
              <div className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900">
                <p>Kullanıcının tüm oturumları kapatılır; yeni rolüyle yeniden giriş yapar.</p>
                {lost.length > 0 && (
                  <p className="mt-1">Yeni rolde geçerli olmayan yetkiler kaldırılır: {lost.map((p) => PERMISSION_LABELS[p.permission].label).join(', ')}.</p>
                )}
                {role !== user.role && grantDefaults && gained.length > 0 && (
                  <p className="mt-1">Verilecek yetkiler: {gained.map((p) => PERMISSION_LABELS[p].label).join(', ')}.</p>
                )}
              </div>
            )}

            {mutation.isError && !isConfirmationCancelled(mutation.error) && (
              <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
                {describeApiError(mutation.error, { ...ADMIN_ERROR_MESSAGES, NOT_FOUND: 'Kullanıcı bulunamadı.' })}
              </p>
            )}

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setOpen(false)}
                disabled={mutation.isPending}
                className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
              >
                Vazgeç
              </button>
              <button
                type="submit"
                disabled={mutation.isPending || unchanged}
                title={unchanged ? 'Rol ve şube değişmedi.' : undefined}
                className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {mutation.isPending ? 'Kaydediliyor…' : 'Değiştir'}
              </button>
            </div>
          </form>
          {confirmationDialog}
        </DialogShell>
      )}
    </>
  );
}
