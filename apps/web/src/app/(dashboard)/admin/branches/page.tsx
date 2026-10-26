'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { formatDateTime } from '../_components/labels';
import { BranchFormDialog, DeleteBranchDialog } from './_components/branch-dialogs';
import { BRANCH_LOOKUP_KEY, branchKeys, listBranchRows, type BranchRow } from '@/lib/branch-api';
import { describeApiError } from '@/lib/errors';
import { formatCount } from '@/lib/money-format';
import { useAuthStore } from '@/store/auth.store';

type Dialog = { kind: 'add' } | { kind: 'edit'; branch: BranchRow } | { kind: 'delete'; branch: BranchRow } | null;

export default function BranchesPage() {
  const role = useAuthStore((s) => s.user?.role);
  const allowed = role === 'SYSTEM_ADMIN' || role === 'GENERAL_MANAGER';
  const queryClient = useQueryClient();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const query = useQuery({ queryKey: branchKeys.all, queryFn: listBranchRows, enabled: allowed });

  if (!allowed) {
    return (
      <div className="rounded-lg border border-red-200 bg-red-50 p-6 text-center">
        <p className="text-lg font-semibold text-red-800">403 — Erişim Reddedildi</p>
        <p className="mt-1 text-sm text-red-700">Şube yönetimini yalnızca Genel Müdür ve Sistem Yöneticileri kullanabilir.</p>
      </div>
    );
  }

  // Every branch list (this table, the user screens, the branch filters) reloads.
  const done = (message: string): void => {
    setDialog(null);
    setNotice(message);
    void queryClient.invalidateQueries({ queryKey: branchKeys.all });
    void queryClient.invalidateQueries({ queryKey: BRANCH_LOOKUP_KEY });
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Şubeler</h1>
          <p className="mt-1 text-sm text-slate-500">Şube ekleyin, adını veya kodunu düzeltin. Yalnızca boş bir şube silinebilir.</p>
        </div>
        <button
          type="button"
          onClick={() => {
            setNotice(null);
            setDialog({ kind: 'add' });
          }}
          className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
        >
          Yeni Şube
        </button>
      </div>

      {notice && (
        <div role="status" className="flex items-start justify-between gap-3 rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Kapat" className="text-emerald-700 hover:text-emerald-900">
            ×
          </button>
        </div>
      )}

      {query.isPending && <p className="text-sm text-slate-500">Yükleniyor…</p>}
      {query.isError && (
        <p role="alert" className="text-sm text-red-600">
          {describeApiError(query.error, {}, 'Şubeler yüklenemedi.')}
        </p>
      )}

      {query.isSuccess && (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white shadow-sm">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-3">Kod</th>
                <th className="px-4 py-3">Şube Adı</th>
                <th className="px-4 py-3 text-right">Kullanıcı</th>
                <th className="px-4 py-3 text-right">Müşteri</th>
                <th className="px-4 py-3 text-right">Dosya</th>
                <th className="px-4 py-3">Durum</th>
                <th className="px-4 py-3">Oluşturulma</th>
                <th className="px-4 py-3">
                  <span className="sr-only">İşlemler</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {query.data.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                    Henüz şube yok. “Yeni Şube” ile ilkini ekleyin.
                  </td>
                </tr>
              ) : (
                query.data.map((b) => {
                  const empty = b.userCount + b.customerCount + b.fileCount === 0;
                  return (
                    <tr key={b.id}>
                      <td className="whitespace-nowrap px-4 py-3 font-mono text-xs text-slate-700">{b.code}</td>
                      <td className="px-4 py-3 font-medium text-slate-900">{b.name}</td>
                      <td className="px-4 py-3 text-right tabular-nums text-slate-700">{formatCount(b.userCount)}</td>
                      <td className="px-4 py-3 text-right tabular-nums text-slate-700">{formatCount(b.customerCount)}</td>
                      <td className="px-4 py-3 text-right tabular-nums text-slate-700">{formatCount(b.fileCount)}</td>
                      <td className="px-4 py-3">
                        <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${b.isActive ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-600'}`}>
                          {b.isActive ? 'Aktif' : 'Kapalı'}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-slate-500">{formatDateTime(b.createdAt)}</td>
                      <td className="whitespace-nowrap px-4 py-3 text-right">
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setNotice(null);
                              setDialog({ kind: 'edit', branch: b });
                            }}
                            className="rounded-md border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                          >
                            Düzenle
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setNotice(null);
                              setDialog({ kind: 'delete', branch: b });
                            }}
                            title={empty ? undefined : 'Kullanıcısı, müşterisi veya dosyası olan şube silinemez.'}
                            className="rounded-md border border-red-300 px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50"
                          >
                            Sil
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      )}

      {dialog?.kind === 'add' && <BranchFormDialog onClose={() => setDialog(null)} onSaved={(b) => done(`${b.code} — ${b.name} eklendi.`)} />}
      {dialog?.kind === 'edit' && (
        <BranchFormDialog branch={dialog.branch} onClose={() => setDialog(null)} onSaved={(b) => done(`${b.code} — ${b.name} güncellendi.`)} />
      )}
      {dialog?.kind === 'delete' && (
        <DeleteBranchDialog
          branch={dialog.branch}
          onClose={() => setDialog(null)}
          onDeleted={() => done(`${dialog.branch.code} — ${dialog.branch.name} silindi.`)}
        />
      )}
    </div>
  );
}
