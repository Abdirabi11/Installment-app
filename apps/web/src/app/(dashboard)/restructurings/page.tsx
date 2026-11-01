'use client';

import { CHANGE_REQUEST_KIND_LABELS, CHANGE_REQUEST_STATUS_LABELS, type ChangeRequestStatus } from '@alacak-takip/shared';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';

import { Pagination } from '../_components/pagination';
import { CHANGE_REQUESTS_COUNT_KEY, countActionableChangeRequests, listChangeRequests } from '@/lib/change-request-api';
import { getApiErrorMessage } from '@/lib/errors';
import { formatMinorUnits } from '@/lib/money-format';
import { canApproveAnyChange } from '@/lib/permissions';
import { useAuthStore } from '@/store/auth.store';

const DATE_TIME = new Intl.DateTimeFormat('tr-TR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Istanbul' });
type Tab = 'ACTIONABLE' | ChangeRequestStatus | 'ALL';
const TABS: ReadonlyArray<{ id: Tab; label: string }> = [
  { id: 'ACTIONABLE', label: 'Bekleyen' },
  { id: 'PENDING', label: 'Tüm Bekleyenler' },
  { id: 'APPROVED', label: 'Onaylananlar' },
  { id: 'REJECTED', label: 'Reddedilenler' },
  { id: 'ALL', label: 'Tümü' },
];

// §3 "Yapılandırmalar". Yapılandırma itself (§24–25) is phase 2 (§42); until
// it is built this screen holds the change requests that follow the same
// "talep → Onayla / Reddet" pattern (§25): vade değiştirme, borç azaltma,
// borç silme — in the user's scope (a branch manager sees their branch).
// "Bekleyen": what the user may decide now, with the sidebar's count.
export default function RestructuringsPage() {
  const user = useAuthStore((s) => s.user);
  const approver = canApproveAnyChange(user);
  const [tab, setTab] = useState<Tab>(approver ? 'ACTIONABLE' : 'PENDING');
  const [page, setPage] = useState(1);
  const count = useQuery({ queryKey: CHANGE_REQUESTS_COUNT_KEY, queryFn: countActionableChangeRequests, enabled: approver });
  const query = useQuery({
    queryKey: ['change-requests', tab, page],
    queryFn: () =>
      listChangeRequests({
        page,
        pageSize: 20,
        ...(tab === 'ACTIONABLE' ? { actionable: true } : tab === 'ALL' ? {} : { status: tab }),
      }),
  });

  return (
    <div className="flex flex-col gap-4">
      <div>
        <h1 className="text-xl font-semibold text-slate-900">Yapılandırmalar</h1>
        <p className="mt-1 text-sm text-slate-500">
          Vade değişikliği, borç azaltma ve borç silme talepleri. Yapılandırma (yeni ödeme planı) modülü ikinci aşamada eklenecektir.
        </p>
      </div>
      <div role="tablist" className="flex flex-wrap gap-2">
        {TABS.filter((t) => approver || t.id !== 'ACTIONABLE').map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => {
              setTab(t.id);
              setPage(1);
            }}
            className={`inline-flex items-center gap-2 rounded-md px-3 py-1.5 text-sm font-medium ${tab === t.id ? 'bg-slate-900 text-white' : 'border border-slate-300 text-slate-700 hover:bg-slate-50'}`}
          >
            {t.label}
            {t.id === 'ACTIONABLE' && (count.data ?? 0) > 0 && (
              <span className="rounded-full bg-red-600 px-1.5 text-[11px] font-semibold text-white">{count.data}</span>
            )}
          </button>
        ))}
      </div>

      {query.isPending && <p className="text-sm text-slate-500">Yükleniyor…</p>}
      {query.isError && (
        <p role="alert" className="text-sm text-red-600">
          {getApiErrorMessage(query.error, 'Talepler yüklenemedi.')}
        </p>
      )}
      {query.isSuccess && query.data.items.length === 0 && <p className="text-sm text-slate-500">Gösterilecek talep yok.</p>}
      {query.isSuccess && query.data.items.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white shadow-sm">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-3">Tür</th>
                <th className="px-4 py-3">Dosya No</th>
                <th className="px-4 py-3">Şube</th>
                <th className="px-4 py-3">Talep Eden</th>
                <th className="px-4 py-3">Tarih</th>
                <th className="px-4 py-3 text-right">Tutar</th>
                <th className="px-4 py-3">Durum</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {query.data.items.map((r) => {
                const amount = BigInt(r.snapshot.difference);
                return (
                  <tr key={r.id}>
                    <td className="px-4 py-2 font-medium text-slate-900">
                      {CHANGE_REQUEST_KIND_LABELS[r.kind]}
                      {r.snapshot.legalFollowUp && <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-900">Hukuki takip</span>}
                    </td>
                    <td className="px-4 py-2">
                      <Link href={`/files/${r.fileId}`} className="underline-offset-2 hover:underline">
                        {r.fileNo}
                      </Link>
                    </td>
                    <td className="px-4 py-2 text-slate-600">{r.branchName}</td>
                    <td className="px-4 py-2 text-slate-600">{r.requestedBy.fullName ?? '—'}</td>
                    <td className="px-4 py-2 text-slate-600">{DATE_TIME.format(new Date(r.requestedAt))}</td>
                    <td className="px-4 py-2 text-right">{amount > 0n ? formatMinorUnits(amount, r.snapshot.currency) : '—'}</td>
                    <td className="px-4 py-2">{CHANGE_REQUEST_STATUS_LABELS[r.status]}</td>
                    <td className="px-4 py-2 text-right">
                      <Link href={`/restructurings/${r.id}`} className="rounded-md border border-slate-300 px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50">
                        {r.canDecide ? 'İncele / Karar Ver' : 'Görüntüle'}
                      </Link>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {query.isSuccess && <Pagination page={page} pageSize={20} total={query.data.total} onPageChange={setPage} />}
    </div>
  );
}
