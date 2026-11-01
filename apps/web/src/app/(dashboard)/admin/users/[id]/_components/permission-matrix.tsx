'use client';

import { PERMISSION_ELIGIBLE_ROLES, grantPermissionSchema, permissionSchema, type PermissionInput } from '@alacak-takip/shared';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';

import { ADMIN_ERROR_MESSAGES, PERMISSION_LABELS, ROLE_LABELS, formatDateTime } from '../../../_components/labels';
import { ReasonAction } from '../../../../_components/reason-action';
import { isConfirmationCancelled, useConfirmationStep } from '../../../../_components/confirm-action-dialog';

import { grantPermission, revokePermission } from '@/lib/admin-api';
import type { AdminUser } from '@/lib/admin-types';
import { describeApiError } from '@/lib/errors';
import { useIdempotencyKey } from '@/lib/idempotency';

type PermissionMatrixProps = {
  user: AdminUser;
  isSelf: boolean;
  onChanged: (user: AdminUser) => void;
};

// §13.2's PERM column for one user. Grant/revoke are MANAGE_USER_SECURITY.
// Eligibility is shown from the shared table the API
// enforces (PERMISSION_ELIGIBLE_ROLES, kept equal to rbac.ts by a test) —
// an ineligible permission is not offered rather than offered and refused.
export function PermissionMatrix({ user, isSelf, onChanged }: PermissionMatrixProps) {
  const [granting, setGranting] = useState<PermissionInput | null>(null);
  const granted = new Map(user.permissions.map((p) => [p.permission, p]));
  const blockedReason = isSelf
    ? 'Kendi yetkilerinizi değiştiremezsiniz.'
    : !user.isActive
      ? 'Pasif kullanıcıya yetki verilemez.'
      : null;

  return (
    <section className="rounded-lg border border-slate-200 bg-white shadow-sm">
      <div className="border-b border-slate-200 px-4 py-3">
        <h2 className="font-semibold text-slate-900">Yetkiler</h2>
        <p className="text-sm text-slate-500">
          Rol: {ROLE_LABELS[user.role]}. Verme ve geri alma işlemleri denetim kaydına yazılır.
        </p>
        {blockedReason && <p className="mt-1 text-sm text-amber-700">{blockedReason}</p>}
      </div>
      <div className="overflow-x-auto">
        <table className="min-w-full divide-y divide-slate-200 text-sm">
          <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-4 py-3">Yetki</th>
              <th className="px-4 py-3">Durum</th>
              <th className="px-4 py-3">Verilme / Bitiş</th>
              <th className="px-4 py-3 text-right">İşlem</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {permissionSchema.options.map((permission) => {
              const eligible = PERMISSION_ELIGIBLE_ROLES[permission].includes(user.role);
              const grant = granted.get(permission);
              const expired = grant?.expiresAt ? new Date(grant.expiresAt) <= new Date() : false;
              const meta = PERMISSION_LABELS[permission];
              return (
                <tr key={permission} className={eligible || grant ? '' : 'text-slate-400'}>
                  <td className="px-4 py-3">
                    <p className={`font-medium ${eligible || grant ? 'text-slate-900' : ''}`}>{meta.label}</p>
                    <p className="text-xs text-slate-500">
                      {meta.description} · <code>{permission}</code>
                    </p>
                  </td>
                  <td className="px-4 py-3">
                    {grant && !eligible ? (
                      // A grant from before the role matrix changed (e.g. a
                      // branch manager's COLLECTION_CANCEL before 2026-10-29):
                      // the API checks the role first, so it does nothing.
                      <span
                        title="Bu rol artık bu işlemi yapamaz; yetki kaydı hiçbir etki yapmaz. Temizlemek için geri alın."
                        className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800"
                      >
                        Etkisiz — rol için geçerli değil
                      </span>
                    ) : grant ? (
                      <span
                        className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                          expired ? 'bg-slate-200 text-slate-600' : 'bg-emerald-100 text-emerald-800'
                        }`}
                      >
                        {expired ? 'Süresi doldu' : 'Verildi'}
                      </span>
                    ) : eligible ? (
                      <span className="text-xs text-slate-500">Yok</span>
                    ) : (
                      <span className="text-xs">Bu rol için geçerli değil</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-600">
                    {grant ? (
                      <>
                        {formatDateTime(grant.grantedAt)}
                        <br />
                        {grant.expiresAt ? `→ ${formatDateTime(grant.expiresAt)}` : 'Süresiz'}
                      </>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td className="px-4 py-3 text-right">
                    {grant ? (
                      <ReasonAction
                        label="Geri Al"
                        title={`${meta.label} yetkisini geri al`}
                        description={`${user.fullName} bu işlemi artık yapamayacak.`}
                        confirmLabel="Yetkiyi Geri Al"
                        tone="danger"
                        disabled={isSelf}
                        {...(isSelf ? { disabledReason: 'Kendi yetkilerinizi değiştiremezsiniz.' } : {})}
                        requirePassword
                        run={(reason, key, confirmPassword) => revokePermission(user.id, permission, reason, key, confirmPassword)}
                        onSuccess={onChanged}
                        errorMessages={ADMIN_ERROR_MESSAGES}
                      />
                    ) : (
                      eligible && (
                        <button
                          type="button"
                          disabled={blockedReason !== null}
                          title={blockedReason ?? undefined}
                          onClick={() => setGranting(permission)}
                          className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          Ver
                        </button>
                      )
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {granting && (
        <GrantDialog
          user={user}
          permission={granting}
          onClose={() => setGranting(null)}
          onGranted={(updated) => {
            setGranting(null);
            onChanged(updated);
          }}
        />
      )}
    </section>
  );
}

type GrantDialogProps = {
  user: AdminUser;
  permission: PermissionInput;
  onClose: () => void;
  onGranted: (user: AdminUser) => void;
};

// Grant takes an optional expiry (a temporary grant, e.g. cover for a
// holiday) as well as the reason — so it has its own dialog.
function GrantDialog({ user, permission, onClose, onGranted }: GrantDialogProps) {
  const { key, renew } = useIdempotencyKey();
  // High-risk admin action: the last step asks for the admin's own password.
  const { confirm, dialog: confirmationDialog } = useConfirmationStep();
  const [reason, setReason] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [issues, setIssues] = useState<Partial<Record<'reason' | 'expiresAt', string>>>({});
  const meta = PERMISSION_LABELS[permission];

  const mutation = useMutation({
    mutationFn: (input: { permission: PermissionInput; reason: string; expiresAt?: Date }) =>
      confirm({
        title: 'Yetki vermeyi onayla',
        summary: `${user.fullName} kullanıcısına ${meta.label} yetkisi verilecek.`,
        requirePassword: true,
        run: (confirmPassword) => grantPermission(user.id, input, key, confirmPassword),
      }),
    onSuccess: (updated) => {
      renew();
      onGranted(updated);
    },
  });

  const submit = (): void => {
    // The browser gives a local date-time; the API wants an instant.
    const candidate = { permission, reason, ...(expiresAt ? { expiresAt: new Date(expiresAt) } : {}) };
    const parsed = grantPermissionSchema.safeParse(candidate);
    const next: typeof issues = {};
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        if (issue.path[0] === 'reason') next.reason = 'Gerekçe en az 3 karakter olmalıdır.';
        if (issue.path[0] === 'expiresAt') next.expiresAt = 'Geçerli bir tarih girin.';
      }
    } else if (parsed.data.expiresAt && parsed.data.expiresAt <= new Date()) {
      next.expiresAt = 'Bitiş tarihi gelecekte olmalıdır.';
    }
    setIssues(next);
    if (parsed.success && Object.keys(next).length === 0) {
      mutation.mutate({
        permission,
        reason: parsed.data.reason,
        ...(parsed.data.expiresAt ? { expiresAt: parsed.data.expiresAt } : {}),
      });
    }
  };

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 p-4">
      <div className="w-full max-w-md rounded-lg bg-white p-6 shadow-lg">
        <h2 className="text-lg font-semibold text-slate-900">{meta.label} yetkisi ver</h2>
        <p className="mt-1 text-sm text-slate-500">
          {user.fullName} — {meta.description.toLocaleLowerCase('tr-TR')}.
        </p>
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
          className="mt-4 flex flex-col gap-3"
        >
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-slate-700">Bitiş (isteğe bağlı — boş bırakılırsa süresiz)</span>
            <input
              type="datetime-local"
              value={expiresAt}
              onChange={(e) => setExpiresAt(e.target.value)}
              className="rounded-md border border-slate-300 px-3 py-2"
            />
            {issues.expiresAt && <span className="text-xs text-red-600">{issues.expiresAt}</span>}
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-slate-700">Gerekçe (denetim kaydına yazılır)</span>
            <textarea
              rows={3}
              autoFocus
              maxLength={500}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="rounded-md border border-slate-300 px-3 py-2"
            />
            {issues.reason && <span className="text-xs text-red-600">{issues.reason}</span>}
          </label>

          {mutation.isError && !isConfirmationCancelled(mutation.error) && (
            <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
              {describeApiError(mutation.error, ADMIN_ERROR_MESSAGES)}
            </p>
          )}

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={mutation.isPending}
              className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
            >
              Vazgeç
            </button>
            <button
              type="submit"
              disabled={mutation.isPending}
              className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60"
            >
              {mutation.isPending ? 'İşleniyor…' : 'Yetkiyi Ver'}
            </button>
          </div>
        </form>
      </div>
      {confirmationDialog}
    </div>
  );
}
