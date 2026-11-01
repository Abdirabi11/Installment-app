'use client';

import { AGING_CLASS_LABELS, type AgingClassCode, type ReceivableTypeInput } from '@alacak-takip/shared';
import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { BranchSelect } from '../_components/filters/lookup-selects';
import { Pagination } from '../_components/pagination';
import { ReceivableTypeBadge } from '../_components/receivable-type-badge';
import { TypeSelect } from '../_components/type-select';
import { getApiErrorMessage } from '@/lib/errors';
import { listOverdue } from '@/lib/menu-lists-api';
import { formatCount, formatMinorUnits } from '@/lib/money-format';
import { useAuthStore } from '@/store/auth.store';

// §20 class colours: mild → severe.
const CLASS_TONE: Record<AgingClassCode, string> = {
  NEW_OVERDUE: 'border-amber-200 bg-amber-50',
  FIRST_FOLLOW_UP: 'border-amber-300 bg-amber-50',
  SECOND_FOLLOW_UP: 'border-orange-300 bg-orange-50',
  CRITICAL_30: 'border-orange-400 bg-orange-50',
  HIGH_RISK: 'border-red-300 bg-red-50',
  VERY_HIGH_RISK: 'border-red-400 bg-red-50',
  LEGAL_CANDIDATE: 'border-rose-500 bg-rose-50',
};
const dayTr = (d: string): string => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;

// §3 "Gecikmiş Alacaklar" / §20: the overdue installments grouped by the
// gecikme sınıfları from Sistem Ayarları (default 1–3 Yeni Gecikme … 90+
// Hukuki Takip Adayı). A class card filters the list; a row opens the file.
export default function OverduePage() {
  const router = useRouter();
  const role = useAuthStore((s) => s.user?.role);
  const [agingClass, setAgingClass] = useState<AgingClassCode | ''>('');
  const [type, setType] = useState<ReceivableTypeInput | ''>('');
  const [branchId, setBranchId] = useState('');
  const [page, setPage] = useState(1);
  const params = { agingClass, type, branchId, page, pageSize: 25 };
  const query = useQuery({ queryKey: ['overdue', params], queryFn: () => listOverdue(params) });

  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-xl font-semibold text-slate-900">Gecikmiş Alacaklar</h1>
      <div className="flex flex-wrap items-end gap-4 rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-slate-600">Alacak Türü</span>
          <TypeSelect value={type} onChange={(v) => { setType(v); setPage(1); }} />
        </label>
        {(role === 'ACCOUNTING' || role === 'GENERAL_MANAGER') && (
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-slate-600">Şube</span>
            <BranchSelect value={branchId} onChange={(v) => { setBranchId(v); setPage(1); }} />
          </label>
        )}
      </div>
      {query.isError && <p role="alert" className="text-sm text-red-600">{getApiErrorMessage(query.error, 'Gecikmiş alacaklar yüklenemedi.')}</p>}
      {query.isPending && <p className="text-sm text-slate-500">Yükleniyor…</p>}
      {query.isSuccess && (
        <>
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
            {query.data.classes.map((c) => (
              <li key={c.code}>
                <button
                  type="button"
                  aria-pressed={agingClass === c.code}
                  onClick={() => { setAgingClass(agingClass === c.code ? '' : c.code); setPage(1); }}
                  title={`${c.label} (${c.rangeLabel}): ${formatMinorUnits(c.amount, 'TRY')} · ${formatCount(c.fileCount)} dosya — listele`}
                  className={`w-full rounded-lg border p-3 text-left transition hover:shadow-md ${CLASS_TONE[c.code]} ${agingClass === c.code ? 'ring-2 ring-slate-900' : ''}`}
                >
                  <p className="text-xs font-semibold text-slate-700">{c.label}</p>
                  <p className="text-[11px] text-slate-500">{c.rangeLabel}</p>
                  <p className="mt-1 text-base font-semibold tabular-nums text-slate-900">{formatMinorUnits(c.amount, 'TRY')}</p>
                  <p className="text-xs text-slate-500">{formatCount(c.fileCount)} dosya · {formatCount(c.installmentCount)} taksit</p>
                </button>
              </li>
            ))}
          </ul>
          <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white shadow-sm">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-3">Gecikme Sınıfı</th>
                  <th className="px-4 py-3">Dosya</th>
                  <th className="px-4 py-3">Müşteri</th>
                  <th className="px-4 py-3">Taksit</th>
                  <th className="px-4 py-3">Vade</th>
                  <th className="px-4 py-3 text-right">Gün</th>
                  <th className="px-4 py-3 text-right">Kalan</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {query.data.items.length === 0 && <tr><td colSpan={7} className="px-4 py-6 text-center text-slate-500">Gecikmiş taksit yok.</td></tr>}
                {query.data.items.map((i) => (
                  <tr key={i.installmentId} onClick={() => router.push(`/files/${i.fileId}`)} className="cursor-pointer hover:bg-slate-50" title="Dosyayı aç">
                    <td className="px-4 py-2 font-medium text-slate-800">{AGING_CLASS_LABELS[i.agingClass]}</td>
                    <td className="px-4 py-2">{i.fileNo} <ReceivableTypeBadge type={i.type} className="ml-1" /></td>
                    <td className="px-4 py-2">{i.customerName}</td>
                    <td className="px-4 py-2 text-slate-600">{i.seq}. taksit</td>
                    <td className="px-4 py-2 text-slate-600">{dayTr(i.effectiveDueDate)}</td>
                    <td className="px-4 py-2 text-right tabular-nums text-red-700">{i.daysOverdue}</td>
                    <td className="px-4 py-2 text-right tabular-nums">{formatMinorUnits(i.openAmount, i.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <Pagination page={page} pageSize={25} total={query.data.total} onPageChange={setPage} />
          </div>
        </>
      )}
    </div>
  );
}
