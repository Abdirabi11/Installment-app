'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams } from 'next/navigation';
import { useState } from 'react';

import { BackButton } from '../../../_components/back-button';
import { useStepUp } from '../../../_components/step-up-dialog';
import { AdminOnly } from '../../_components/admin-only';
import { ADMIN_ERROR_MESSAGES, ROLE_LABELS, formatDateTime } from '../../_components/labels';
import { ReasonAction } from '../../../_components/reason-action';
import { ChangeAccessAction } from './_components/change-access-action';
import { EditDetailsAction } from './_components/edit-details-action';
import { ResetPasswordAction } from './_components/reset-password-action';
import { PermissionMatrix } from './_components/permission-matrix';

import {
  adminUserKeys,
  deactivateUser,
  getUser,
  listBranches,
  listSessions,
  reactivateUser,
  resetTotp,
  revokeAllSessions,
} from '@/lib/admin-api';
import type { AdminUser } from '@/lib/admin-types';
import { describeApiError } from '@/lib/errors';
import { useAuthStore } from '@/store/auth.store';

export default function AdminUserDetailPage() {
  return (
    <AdminOnly>
      <UserDetail />
    </AdminOnly>
  );
}

function UserDetail() {
  const { id: userId } = useParams<{ id: string }>();
  const queryClient = useQueryClient();
  const currentUserId = useAuthStore((s) => s.user?.id);
  const { requestStepUp, dialog: stepUpDialog } = useStepUp();
  const [notice, setNotice] = useState<string | null>(null);

  const user = useQuery({ queryKey: adminUserKeys.detail(userId), queryFn: () => getUser(userId) });
  const sessions = useQuery({ queryKey: adminUserKeys.sessions(userId), queryFn: () => listSessions(userId) });
  const branches = useQuery({ queryKey: ['admin-branches'], queryFn: listBranches, staleTime: 5 * 60_000 });

  // A change to one user can alter the list (status, 2FA column) as well as
  // this page's detail and sessions — refresh everything under admin-users.
  const refresh = (updated?: AdminUser): void => {
    if (updated) queryClient.setQueryData(adminUserKeys.detail(userId), updated);
    void queryClient.invalidateQueries({ queryKey: adminUserKeys.all });
  };
  const done = (message: string, updated?: AdminUser): void => {
    setNotice(message);
    refresh(updated);
  };

  if (user.isPending) return <p className="text-sm text-slate-500">Yükleniyor…</p>;
  if (user.isError) {
    return (
      <div className="flex flex-col gap-4">
        <BackButton fallbackHref="/admin/users" />
        <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
          {describeApiError(user.error, { NOT_FOUND: 'Kullanıcı bulunamadı.' }, 'Kullanıcı yüklenemedi.')}
        </p>
      </div>
    );
  }

  const u = user.data;
  const isSelf = u.id === currentUserId;
  const selfReason = 'Bu işlemi kendi hesabınız üzerinde yapamazsınız.';
  const branch = u.branchId ? branches.data?.find((b) => b.id === u.branchId) : undefined;

  return (
    <div className="flex flex-col gap-6">
      <BackButton fallbackHref="/admin/users" />

      <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-xl font-semibold text-slate-900">
              {u.fullName}
              {isSelf && <span className="ml-2 text-sm font-normal text-slate-500">(siz)</span>}
            </h1>
            <p className="text-sm text-slate-600">{u.email}</p>
            <div className="mt-2 flex flex-wrap gap-2 text-xs">
              <span className={`rounded-full px-2 py-0.5 font-medium ${u.isActive ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-600'}`}>
                {u.isActive ? 'Aktif' : 'Pasif'}
              </span>
              <span className="rounded-full bg-slate-100 px-2 py-0.5 font-medium text-slate-700">{ROLE_LABELS[u.role]}</span>
              <span className={`rounded-full px-2 py-0.5 font-medium ${u.totpEnabled ? 'bg-sky-100 text-sky-800' : 'bg-amber-100 text-amber-800'}`}>
                {u.totpEnabled ? '2FA kurulu' : '2FA kurulmamış'}
              </span>
              {u.mustChangePassword && <span className="rounded-full bg-amber-100 px-2 py-0.5 font-medium text-amber-800">Geçici şifre</span>}
            </div>
          </div>
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-sm">
            <dt className="text-slate-500">Şube</dt>
            <dd className="text-slate-800">{u.branchId ? (branch ? `${branch.code} — ${branch.name}` : '…') : '—'}</dd>
            <dt className="text-slate-500">Son giriş</dt>
            <dd className="text-slate-800">{formatDateTime(u.lastLoginAt)}</dd>
            <dt className="text-slate-500">Oluşturulma</dt>
            <dd className="text-slate-800">{formatDateTime(u.createdAt)}</dd>
          </dl>
        </div>

        {notice && (
          <div role="status" className="mt-4 flex items-start justify-between gap-3 rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
            <span>{notice}</span>
            <button type="button" onClick={() => setNotice(null)} aria-label="Kapat" className="text-emerald-700 hover:text-emerald-900">
              ×
            </button>
          </div>
        )}

        <div className="mt-4 flex flex-wrap gap-2 border-t border-slate-100 pt-4">
          <EditDetailsAction
            user={u}
            onSuccess={(updated) => {
              // Editing yourself: the header reads the signed-in user from the auth store.
              if (isSelf) useAuthStore.setState((st) => (st.user ? { user: { ...st.user, fullName: updated.fullName, email: updated.email } } : st));
              done('Kullanıcı bilgileri güncellendi.', updated);
            }}
          />
          <ChangeAccessAction
            user={u}
            branches={branches.data ?? []}
            disabled={isSelf || !branches.isSuccess}
            disabledReason={isSelf ? selfReason : 'Şubeler yükleniyor…'}
            requestStepUp={requestStepUp}
            onSuccess={(r) => {
              const lost = r.permissionsRevoked.length > 0 ? `, ${r.permissionsRevoked.length} yetki kaldırıldı` : '';
              done(`Rol / şube güncellendi; ${r.sessionsRevoked} oturum kapatıldı${lost}.`, r.user);
            }}
          />
          {u.isActive ? (
            <ReasonAction
              label="Kullanıcıyı Pasifleştir"
              title="Kullanıcıyı pasifleştir"
              description="Tüm oturumları anında kapatılır, açık bağlantıları kesilir ve giriş yapamaz. Geri alınabilir."
              confirmLabel="Pasifleştir"
              tone="danger"
              disabled={isSelf}
              disabledReason={selfReason}
              run={(reason, key) => deactivateUser(u.id, reason, key)}
              onSuccess={(r) => done(`Kullanıcı pasifleştirildi; ${r.sessionsRevoked} oturum kapatıldı.`, r.user)}
              errorMessages={ADMIN_ERROR_MESSAGES}
            />
          ) : (
            <ReasonAction
              label="Yeniden Etkinleştir"
              title="Kullanıcıyı yeniden etkinleştir"
              description="Kullanıcı mevcut şifresi ve 2FA'sı ile yeniden giriş yapabilir."
              confirmLabel="Etkinleştir"
              run={(reason, key) => reactivateUser(u.id, reason, key)}
              onSuccess={(updated) => done('Kullanıcı yeniden etkinleştirildi.', updated)}
              errorMessages={ADMIN_ERROR_MESSAGES}
            />
          )}

          <ResetPasswordAction
            user={u}
            disabled={isSelf}
            disabledReason="Kendi şifrenizi buradan sıfırlayamazsınız; mevcut şifrenizle Şifre Değiştir sayfasından değiştirin."
            requestStepUp={requestStepUp}
            onDone={(r) => done(`Şifre sıfırlandı; ${r.sessionsRevoked} oturum kapatıldı. Kullanıcı ilk girişte şifresini değiştirecek.`, r.user)}
          />
          <ReasonAction
            label="Tüm Oturumları Kapat"
            title="Tüm oturumları kapat"
            description="Kullanıcının tüm cihazlardaki oturumları sonlandırılır; yeniden giriş yapması gerekir."
            confirmLabel="Oturumları Kapat"
            tone="danger"
            run={(reason, key) => revokeAllSessions(u.id, reason, key)}
            onSuccess={(r) => done(`${r.revoked} oturum kapatıldı.`)}
            errorMessages={ADMIN_ERROR_MESSAGES}
          />

          <ReasonAction
            label="2FA'yı Sıfırla"
            title="İki adımlı doğrulamayı sıfırla"
            description={
              <>
                Doğrulama uygulaması ve kurtarma kodları silinir, tüm oturumlar kapatılır. Kullanıcı bir sonraki girişte 2FA&apos;yı yeniden
                kurar. <strong>Kimlik doğrulama kodunuz istenecektir.</strong>
              </>
            }
            confirmLabel="2FA'yı Sıfırla"
            tone="danger"
            disabled={isSelf || !u.totpEnabled}
            disabledReason={isSelf ? selfReason : '2FA zaten kurulmamış.'}
            run={(reason, key) => resetTotp(u.id, reason, key)}
            requestStepUp={requestStepUp}
            onSuccess={(r) => done(`2FA sıfırlandı; ${r.sessionsRevoked} oturum kapatıldı, ${r.recoveryCodesCleared} kurtarma kodu silindi.`)}
            errorMessages={ADMIN_ERROR_MESSAGES}
          />
        </div>
      </section>

      <PermissionMatrix user={u} isSelf={isSelf} requestStepUp={requestStepUp} onChanged={(updated) => done('Yetkiler güncellendi.', updated)} />

      <section className="rounded-lg border border-slate-200 bg-white shadow-sm">
        <div className="border-b border-slate-200 px-4 py-3">
          <h2 className="font-semibold text-slate-900">Aktif Oturumlar</h2>
        </div>
        {sessions.isPending && <p className="px-4 py-3 text-sm text-slate-500">Yükleniyor…</p>}
        {sessions.isError && (
          <p role="alert" className="px-4 py-3 text-sm text-red-700">
            {describeApiError(sessions.error, {}, 'Oturumlar yüklenemedi.')}
          </p>
        )}
        {sessions.isSuccess &&
          (sessions.data.length === 0 ? (
            <p className="px-4 py-3 text-sm text-slate-500">Aktif oturum yok.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-sm">
                <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Başlangıç</th>
                    <th className="px-4 py-3">IP</th>
                    <th className="px-4 py-3">Tarayıcı</th>
                    <th className="px-4 py-3">2FA</th>
                    <th className="px-4 py-3">Bitiş</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {sessions.data.map((s) => (
                    <tr key={s.id}>
                      <td className="px-4 py-3 text-slate-700">{formatDateTime(s.createdAt)}</td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-600">{s.ip ?? '—'}</td>
                      <td className="max-w-xs truncate px-4 py-3 text-slate-600" title={s.userAgent ?? undefined}>
                        {s.userAgent ?? '—'}
                      </td>
                      <td className="px-4 py-3 text-slate-600">{s.mfaAt ? formatDateTime(s.mfaAt) : 'Doğrulanmadı'}</td>
                      <td className="px-4 py-3 text-slate-600">{formatDateTime(s.expiresAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
      </section>

      {stepUpDialog}
    </div>
  );
}
