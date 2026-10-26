'use client';

import { grantCustomerBranchAccessSchema } from '@alacak-takip/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { DialogShell } from '../../_components/dialog-shell';
import { ReasonAction } from '../../_components/reason-action';
import {
  customerBranchAccessKey,
  grantCustomerBranchAccess,
  listCustomerBranchAccess,
  revokeCustomerBranchAccess,
} from '@/lib/customer-api';
import type { CustomerBranchAccess } from '@/lib/customer-types';
import { describeApiError, getApiErrorMessage } from '@/lib/errors';
import { useIdempotencyKey } from '@/lib/idempotency';
import { useBranchOptions, useStaffOptions } from '@/lib/lookup-api';
import { canManageCustomerBranchAccess } from '@/lib/permissions';
import { useAuthStore } from '@/store/auth.store';

const formatDate = (iso: string): string => new Date(iso).toLocaleDateString('tr-TR');

// §13.1 shared customer profile. A customer has one home branch; another
// branch works the same profile — and opens its own files — only through a
// grant ACCOUNTING or GENERAL_MANAGER makes here, with a reason that lands
// in the audit trail. Branch staff see who else has access; the override
// controls appear for ACCOUNTING / GM only (the server enforces the rule).
export function BranchAccessPanel({ customerId }: { customerId: string }) {
  const role = useAuthStore((s) => s.user?.role);
  const canManage = canManageCustomerBranchAccess(role);
  const queryClient = useQueryClient();
  const [granting, setGranting] = useState(false);

  const query = useQuery({ queryKey: customerBranchAccessKey(customerId), queryFn: () => listCustomerBranchAccess(customerId) });
  const refresh = (): void => {
    void queryClient.invalidateQueries({ queryKey: customerBranchAccessKey(customerId) });
  };

  if (query.isPending) return null;
  if (query.isError) {
    return (
      <p role="alert" className="text-sm text-red-600">
        {getApiErrorMessage(query.error, 'Şube erişimleri yüklenemedi.')}
      </p>
    );
  }

  const { homeBranch, grants } = query.data;
  const active = grants.filter((g) => g.revokedAt === null);
  const revoked = grants.filter((g) => g.revokedAt !== null);
  // Nothing to say to branch staff about an unshared customer.
  if (!canManage && active.length === 0) return null;

  return (
    <section className="rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Şube Erişimi</h2>
          <p className="mt-1 text-sm text-slate-500">
            Ana şube: <span className="font-medium text-slate-700">{homeBranch.name}</span>. Başka bir şube bu hastaya yeni kayıt açamaz; dosya
            açabilmesi için Muhasebe veya Genel Müdür erişim verir.
          </p>
        </div>
        {canManage && (
          <button
            type="button"
            onClick={() => setGranting(true)}
            className="rounded-md bg-slate-900 px-3 py-2 text-sm font-medium text-white hover:bg-slate-800"
          >
            Şubeye Erişim Ver
          </button>
        )}
      </div>

      {active.length === 0 ? (
        <p className="mt-4 text-sm text-slate-500">Bu müşteri başka bir şubeyle paylaşılmıyor.</p>
      ) : (
        <ul className="mt-4 divide-y divide-slate-100">
          {active.map((g) => (
            <li key={g.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <GrantSummary grant={g} />
              {canManage && (
                <ReasonAction
                  label="Erişimi Kaldır"
                  title={`${g.branchName} erişimini kaldır`}
                  description="Şubenin bu müşteriye ait açık dosyası varsa erişim kaldırılamaz. Geçmiş kayıt silinmez."
                  confirmLabel="Erişimi Kaldır"
                  tone="danger"
                  run={(reason, key) => revokeCustomerBranchAccess(customerId, g.id, reason, key)}
                  onSuccess={refresh}
                />
              )}
            </li>
          ))}
        </ul>
      )}

      {canManage && revoked.length > 0 && (
        <details className="mt-4 text-sm">
          <summary className="cursor-pointer text-slate-600">Geçmiş erişimler ({revoked.length})</summary>
          <ul className="mt-2 divide-y divide-slate-100">
            {revoked.map((g) => (
              <li key={g.id} className="py-2 text-slate-500">
                <GrantSummary grant={g} />
                <p className="mt-1 text-xs">
                  {g.revokedAt ? formatDate(g.revokedAt) : ''} tarihinde {g.revokedByName ?? 'bilinmeyen kullanıcı'} kaldırdı — {g.revokeReason}
                </p>
              </li>
            ))}
          </ul>
        </details>
      )}

      {granting && (
        <GrantDialog
          customerId={customerId}
          homeBranchId={homeBranch.id}
          activeBranchIds={active.map((g) => g.branchId)}
          onClose={() => setGranting(false)}
          onGranted={() => {
            setGranting(false);
            refresh();
          }}
        />
      )}
    </section>
  );
}

function GrantSummary({ grant }: { grant: CustomerBranchAccess }) {
  return (
    <div className="text-sm">
      <p className="font-medium text-slate-900">{grant.branchName}</p>
      <p className="text-slate-500">
        Sorumlu: {grant.assignedUserName ?? 'atanmadı (yalnızca şube müdürü görür)'} · {formatDate(grant.grantedAt)} tarihinde{' '}
        {grant.grantedByName ?? 'bilinmeyen kullanıcı'} verdi — {grant.reason}
      </p>
    </div>
  );
}

type GrantDialogProps = {
  customerId: string;
  homeBranchId: string;
  activeBranchIds: readonly string[];
  onClose: () => void;
  onGranted: () => void;
};

function GrantDialog({ customerId, homeBranchId, activeBranchIds, onClose, onGranted }: GrantDialogProps) {
  const branches = useBranchOptions();
  const staff = useStaffOptions();
  const [branchId, setBranchId] = useState('');
  const [assignedUserId, setAssignedUserId] = useState('');
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const { key, renew } = useIdempotencyKey();

  const eligibleBranches = (branches.data ?? []).filter((b) => b.isActive && b.id !== homeBranchId && !activeBranchIds.includes(b.id));
  const branchStaff = (staff.data ?? []).filter((s) => s.isActive && s.branchId === branchId);

  const parsed = grantCustomerBranchAccessSchema.safeParse({
    branchId,
    reason,
    ...(assignedUserId ? { assignedUserId } : {}),
  });

  const mutation = useMutation({
    mutationFn: () => {
      if (!parsed.success) throw new Error('invalid');
      return grantCustomerBranchAccess(customerId, parsed.data, key);
    },
    onSuccess: () => {
      renew();
      onGranted();
    },
  });

  return (
    <DialogShell title="Şubeye Erişim Ver" subtitle="Seçilen şube bu müşteriyi görür ve kendi alacak dosyasını açabilir.">
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          setTouched(true);
          if (parsed.success) mutation.mutate();
        }}
        className="flex flex-col gap-3"
      >
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-slate-700">Şube</span>
          <select
            value={branchId}
            onChange={(e) => {
              setBranchId(e.target.value);
              setAssignedUserId('');
            }}
            className="rounded-md border border-slate-300 px-3 py-2 shadow-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500"
          >
            <option value="">Şube seçin…</option>
            {eligibleBranches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
          {touched && !branchId && <span className="text-xs text-red-600">Şube seçin.</span>}
        </label>

        <label className="flex flex-col gap-1 text-sm">
          <span className="text-slate-700">Sorumlu personel (isteğe bağlı)</span>
          <select
            value={assignedUserId}
            disabled={!branchId}
            onChange={(e) => setAssignedUserId(e.target.value)}
            className="rounded-md border border-slate-300 px-3 py-2 shadow-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500 disabled:bg-slate-50"
          >
            <option value="">Atanmasın — yalnızca şube müdürü görür</option>
            {branchStaff.map((s) => (
              <option key={s.id} value={s.id}>
                {s.fullName} ({s.role === 'BRANCH_MANAGER' ? 'Şube Müdürü' : 'Tahsilat Personeli'})
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1 text-sm">
          <span className="text-slate-700">Gerekçe (denetim kaydına yazılır)</span>
          <textarea
            rows={3}
            value={reason}
            maxLength={500}
            onChange={(e) => setReason(e.target.value)}
            onBlur={() => setTouched(true)}
            className="rounded-md border border-slate-300 px-3 py-2 shadow-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500"
          />
          {touched && reason.trim().length < 3 && <span className="text-xs text-red-600">Gerekçe en az 3 karakter olmalıdır.</span>}
        </label>

        {mutation.isError && (
          <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
            {describeApiError(mutation.error)}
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
            {mutation.isPending ? 'Kaydediliyor…' : 'Erişim Ver'}
          </button>
        </div>
      </form>
    </DialogShell>
  );
}
