'use client';

import { roleSchema, type RoleInput } from '@alacak-takip/shared';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useMemo, useState } from 'react';

import { Pagination } from '../../_components/pagination';
import { AdminOnly } from '../_components/admin-only';
import { ROLE_LABELS, formatDateTime } from '../_components/labels';
import { CreateUserDialog } from './_components/create-user-dialog';

import { adminUserKeys, listBranches, listUsers } from '@/lib/admin-api';
import type { AdminUserListParams } from '@/lib/admin-types';
import { describeApiError } from '@/lib/errors';

export default function AdminUsersPage() {
  return (
    <AdminOnly>
      <UsersScreen />
    </AdminOnly>
  );
}

function UsersScreen() {
  const [role, setRole] = useState<RoleInput | ''>('');
  const [status, setStatus] = useState<'' | 'true' | 'false'>('');
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const pageSize = 25;

  const params: AdminUserListParams = {
    ...(role ? { role } : {}),
    ...(status ? { isActive: status } : {}),
    page,
    pageSize,
  };

  const users = useQuery({ queryKey: adminUserKeys.list(params), queryFn: () => listUsers(params) });
  const branches = useQuery({ queryKey: ['admin-branches'], queryFn: listBranches, staleTime: 5 * 60_000 });
  const branchName = useMemo(() => new Map((branches.data ?? []).map((b) => [b.id, `${b.code} — ${b.name}`])), [branches.data]);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold text-slate-900">Kullanıcı Yönetimi</h1>
        <button
          type="button"
          onClick={() => setCreating(true)}
          disabled={!branches.isSuccess}
          className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60"
        >
          Yeni Kullanıcı
        </button>
      </div>

      <div className="flex flex-wrap items-end gap-4 rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-slate-600">Rol</span>
          <select
            value={role}
            onChange={(e) => {
              setRole(e.target.value as RoleInput | '');
              setPage(1);
            }}
            className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
          >
            <option value="">Tümü</option>
            {roleSchema.options.map((r) => (
              <option key={r} value={r}>
                {ROLE_LABELS[r]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-slate-600">Durum</span>
          <select
            value={status}
            onChange={(e) => {
              setStatus(e.target.value as '' | 'true' | 'false');
              setPage(1);
            }}
            className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
          >
            <option value="">Tümü</option>
            <option value="true">Aktif</option>
            <option value="false">Pasif</option>
          </select>
        </label>
      </div>

      {users.isPending && <p className="text-sm text-slate-500">Yükleniyor…</p>}
      {users.isError && (
        <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
          {describeApiError(users.error, {}, 'Kullanıcılar yüklenemedi.')}
        </p>
      )}

      {users.isSuccess && (
        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-3">Ad Soyad</th>
                  <th className="px-4 py-3">E-posta</th>
                  <th className="px-4 py-3">Rol</th>
                  <th className="px-4 py-3">Şube</th>
                  <th className="px-4 py-3">Durum</th>
                  <th className="px-4 py-3">2FA</th>
                  <th className="px-4 py-3">Son Giriş</th>
                  <th className="px-4 py-3">
                    <span className="sr-only">İşlemler</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {users.data.items.length === 0 && (
                  <tr>
                    <td colSpan={8} className="px-4 py-6 text-center text-slate-500">
                      Filtrelere uyan kullanıcı yok.
                    </td>
                  </tr>
                )}
                {users.data.items.map((u) => (
                  <tr key={u.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3">
                      <Link href={`/admin/users/${u.id}`} className="font-medium text-slate-900 underline-offset-2 hover:underline">
                        {u.fullName}
                      </Link>
                      {u.mustChangePassword && <span className="ml-2 whitespace-nowrap text-xs text-amber-700">(geçici şifre)</span>}
                    </td>
                    <td className="px-4 py-3 text-slate-600">{u.email}</td>
                    <td className="whitespace-nowrap px-4 py-3 text-slate-700">{ROLE_LABELS[u.role]}</td>
                    <td className="px-4 py-3 text-slate-600">{u.branchId ? (branchName.get(u.branchId) ?? '…') : '—'}</td>
                    <td className="px-4 py-3">
                      <span
                        className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                          u.isActive ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-600'
                        }`}
                      >
                        {u.isActive ? 'Aktif' : 'Pasif'}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-slate-600">{u.totpEnabled ? 'Kurulu' : 'Yok'}</td>
                    <td className="whitespace-nowrap px-4 py-3 text-slate-600">{formatDateTime(u.lastLoginAt)}</td>
                    <td className="px-4 py-3 text-right">
                      {/* Edits (name/email, role/branch, status, permissions) live on the detail page. */}
                      <Link
                        href={`/admin/users/${u.id}`}
                        aria-label={`${u.fullName} — düzenle`}
                        className="rounded-md border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        Düzenle
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pagination page={users.data.page} pageSize={users.data.pageSize} total={users.data.total} onPageChange={setPage} />
        </div>
      )}

      {creating && branches.isSuccess && <CreateUserDialog branches={branches.data} onClose={() => setCreating(false)} />}
    </div>
  );
}
