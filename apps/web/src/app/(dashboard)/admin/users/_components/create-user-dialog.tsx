'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { createUserSchema, defaultPermissionsForRole, isBranchScopedRole, roleSchema, type CreateUserInput } from '@alacak-takip/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useForm } from 'react-hook-form';

import { ADMIN_ERROR_MESSAGES, PERMISSION_LABELS, ROLE_LABELS } from '../../_components/labels';
import { RoleDefaultsCheckbox } from '../../_components/missing-permissions';
import { OneTimeSecret } from '../../_components/one-time-secret';

import { adminUserKeys, createUser } from '@/lib/admin-api';
import type { AdminBranch } from '@/lib/admin-types';
import { describeApiError, getApiErrorCode, getValidationIssues } from '@/lib/errors';
import { useIdempotencyKey } from '@/lib/idempotency';

const inputClass = (invalid: boolean): string =>
  `mt-1 block w-full rounded-md border px-3 py-2 shadow-sm focus:outline-none focus:ring-1 ${
    invalid ? 'border-red-400 focus:ring-red-400' : 'border-slate-300 focus:border-slate-500 focus:ring-slate-500'
  }`;

const FIELDS = ['email', 'fullName', 'role', 'branchId'] as const satisfies ReadonlyArray<keyof CreateUserInput>;
const isField = (f: string): f is (typeof FIELDS)[number] => (FIELDS as readonly string[]).includes(f);

type CreateUserDialogProps = { branches: AdminBranch[]; onClose: () => void };

// §14 onboarding. The server generates the temporary password and returns
// it once; the new user can do nothing but replace it (mustChangePassword).
export function CreateUserDialog({ branches, onClose }: CreateUserDialogProps) {
  const queryClient = useQueryClient();
  const { key, renew } = useIdempotencyKey();
  const [formError, setFormError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    watch,
    setError,
    setValue,
    formState: { errors },
  } = useForm<CreateUserInput>({
    resolver: zodResolver(createUserSchema),
    // Client decision (2026-10): accounting and the owner get their role's
    // special permissions by default — the box starts ticked.
    defaultValues: { email: '', fullName: '', grantRoleDefaults: true },
  });

  const role = watch('role');
  const branchScoped = role !== undefined && isBranchScopedRole(role);
  const rolePermissions = role !== undefined ? defaultPermissionsForRole(role) : [];
  const grantRoleDefaults = watch('grantRoleDefaults') ?? false;

  const mutation = useMutation({
    mutationFn: (values: CreateUserInput) => createUser(values, key),
    onSuccess: () => {
      renew();
      void queryClient.invalidateQueries({ queryKey: adminUserKeys.all });
    },
    onError: (error) => {
      // Field-level problems go next to their field; the rest above the buttons.
      const issues = getValidationIssues(error);
      let placed = false;
      for (const issue of issues) {
        if (isField(issue.field)) {
          setError(issue.field, { message: issue.message });
          placed = true;
        }
      }
      if (getApiErrorCode(error) === 'EMAIL_TAKEN') {
        setError('email', { message: ADMIN_ERROR_MESSAGES['EMAIL_TAKEN'] ?? '' });
        placed = true;
      }
      setFormError(placed ? null : describeApiError(error, ADMIN_ERROR_MESSAGES));
    },
  });

  // The password lives in the mutation result only; reset() drops it.
  const finish = (): void => {
    mutation.reset();
    onClose();
  };

  const onSubmit = handleSubmit((values) => {
    setFormError(null);
    mutation.mutate(values);
  });

  const activeBranches = branches.filter((b) => b.isActive);

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 p-4">
      <div className="w-full max-w-lg rounded-lg bg-white p-6 shadow-lg">
        <h2 className="text-lg font-semibold text-slate-900">Yeni Kullanıcı</h2>

        {mutation.isSuccess ? (
          <div className="mt-4">
            <OneTimeSecret
              title={`${mutation.data.user.fullName} oluşturuldu`}
              label="Geçici şifre"
              value={mutation.data.temporaryPassword}
              onDone={finish}
            >
              <p>
                Şifreyi <strong>{mutation.data.user.email}</strong> kullanıcısına güvenli bir kanaldan (yüz yüze veya telefonla — e-posta
                veya mesajla değil) iletin. Kullanıcı ilk girişte şifresini değiştirmek zorundadır.
              </p>
              {mutation.data.permissionsGranted.length > 0 && (
                <p className="mt-2">
                  Verilen özel yetkiler: {mutation.data.permissionsGranted.map((p) => PERMISSION_LABELS[p].label).join(', ')}.
                </p>
              )}
            </OneTimeSecret>
          </div>
        ) : (
          <form onSubmit={onSubmit} noValidate className="mt-4 flex flex-col gap-4">
            <div>
              <label htmlFor="fullName" className="block text-sm font-medium text-slate-700">
                Ad Soyad
              </label>
              <input id="fullName" autoFocus className={inputClass(!!errors.fullName)} {...register('fullName')} />
              {errors.fullName && <p className="mt-1 text-sm text-red-600">{errors.fullName.message}</p>}
            </div>

            <div>
              <label htmlFor="email" className="block text-sm font-medium text-slate-700">
                E-posta
              </label>
              <input id="email" type="email" autoComplete="off" className={inputClass(!!errors.email)} {...register('email')} />
              {errors.email && <p className="mt-1 text-sm text-red-600">{errors.email.message}</p>}
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="role" className="block text-sm font-medium text-slate-700">
                  Rol
                </label>
                <select
                  id="role"
                  defaultValue=""
                  className={inputClass(!!errors.role)}
                  {...register('role', {
                    setValueAs: (v: string) => (v === '' ? undefined : v),
                    onChange: (e: { target: { value: string } }) => {
                      // Only agents and branch managers carry a branch.
                      if (e.target.value === '' || !isBranchScopedRole(e.target.value as CreateUserInput['role'])) {
                        setValue('branchId', undefined);
                      }
                    },
                  })}
                >
                  <option value="" disabled>
                    Seçin…
                  </option>
                  {roleSchema.options.map((r) => (
                    <option key={r} value={r}>
                      {ROLE_LABELS[r]}
                    </option>
                  ))}
                </select>
                {errors.role && <p className="mt-1 text-sm text-red-600">Bir rol seçin.</p>}
              </div>

              {branchScoped && (
                <div>
                  <label htmlFor="branchId" className="block text-sm font-medium text-slate-700">
                    Şube
                  </label>
                  <select
                    id="branchId"
                    defaultValue=""
                    className={inputClass(!!errors.branchId)}
                    {...register('branchId', { setValueAs: (v: string) => (v === '' ? undefined : v) })}
                  >
                    <option value="">Seçin…</option>
                    {activeBranches.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.code} — {b.name}
                      </option>
                    ))}
                  </select>
                  {errors.branchId && <p className="mt-1 text-sm text-red-600">Bu rol için bir şube seçilmelidir.</p>}
                </div>
              )}
            </div>

            <RoleDefaultsCheckbox
              id="grantRoleDefaults"
              permissions={rolePermissions}
              checked={grantRoleDefaults}
              onChange={(checked) => setValue('grantRoleDefaults', checked)}
            />

            <p className="text-xs text-slate-500">
              Geçici şifre sunucuda üretilir ve yalnızca bir kez gösterilir. Kullanıcı ilk girişte şifresini değiştirir.
            </p>

            {formError && (
              <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
                {formError}
              </p>
            )}

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={finish}
                disabled={mutation.isPending}
                className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
              >
                Vazgeç
              </button>
              <button
                type="submit"
                disabled={mutation.isPending}
                className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {mutation.isPending ? 'Oluşturuluyor…' : 'Kullanıcı Oluştur'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
