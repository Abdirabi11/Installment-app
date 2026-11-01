'use client';

import type { ReceivableTypeInput } from '@alacak-takip/shared';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';

import { Pagination } from '../_components/pagination';
import { ReceivableTypeBadge } from '../_components/receivable-type-badge';
import { TypeSelect } from '../_components/type-select';
import { getApiErrorMessage } from '@/lib/errors';
import { listLegalCandidates } from '@/lib/menu-lists-api';
import { formatMinorUnits } from '@/lib/money-format';

const LEGAL_STATUS_LABELS: Record<string, string> = { NONE: 'Yok', CANDIDATE: 'Aday', TRANSFERRED: 'Devredildi', IN_PROCEEDINGS: 'İşlemde', RESOLVED: 'Çözüldü' };
const dayTr = (d: string | null): string => (d ? new Date(d).toLocaleDateString('tr-TR', { timeZone: 'Europe/Istanbul' }) : '—');

// §3 "Hukuki Takip" — §26 "Belirlenen süreyi aşan dosyalar Hukuki Takip
// Adayları listesine düşmelidir". Hukuki Takip itself (aktarım, §26–27) is
// phase 2 (§42): this list is read-only. The threshold is the last §20
// gecikme sınıfı (Sistem Ayarları, default 90+ gün).
export default function LegalPage() {
  const [type, setType] = useState<ReceivableTypeInput | ''>('');
  const [page, setPage] = useState(1);
  const params = { type, page, pageSize: 25 };
  const query = useQuery({ queryKey: ['legal-candidates', params], queryFn: () => listLegalCandidates(params) });

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-xl font-semibold text-slate-900">Hukuki Takip</h1>
        <p className="mt-1 text-sm text-slate-500">
          Hukuki Takip Adayları{query.isSuccess ? ` — en eski açık taksiti ${query.data.thresholdDays - 1} günden fazla gecikmiş dosyalar` : ''}. Hukuka aktarım ikinci aşamada eklenecektir.
        </p>
      </div>
      <label className="flex w-fit flex-col gap-1 text-sm">
        <span className="text-slate-600">Alacak Türü</span>
        <TypeSelect value={type} onChange={(v) => { setType(v); setPage(1); }} />
      </label>
      {query.isPending && <p className="text-sm text-slate-500">Yükleniyor…</p>}
      {query.isError && <p role="alert" className="text-sm text-red-600">{getApiErrorMessage(query.error, 'Liste yüklenemedi.')}</p>}
      {query.isSuccess && (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white shadow-sm">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-3">Dosya</th>
                <th className="px-4 py-3">Müşteri</th>
                <th className="px-4 py-3 text-right">Gecikme (gün)</th>
                <th className="px-4 py-3 text-right">Borç Tutarı</th>
                <th className="px-4 py-3 text-right">Gecikmiş Tutar</th>
                <th className="px-4 py-3">Son Ödeme</th>
                <th className="px-4 py-3">Son Görüşme</th>
                <th className="px-4 py-3">Hukuki Durum</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {query.data.items.length === 0 && <tr><td colSpan={8} className="px-4 py-6 text-center text-slate-500">Hukuki takip adayı dosya yok.</td></tr>}
              {query.data.items.map((f) => (
                <tr key={f.fileId}>
                  <td className="px-4 py-2"><Link href={`/files/${f.fileId}`} className="font-medium underline-offset-2 hover:underline">{f.fileNo}</Link> <ReceivableTypeBadge type={f.type} className="ml-1" /></td>
                  <td className="px-4 py-2"><Link href={`/customers/${f.customerId}`} className="underline-offset-2 hover:underline">{f.customerName}</Link></td>
                  <td className="px-4 py-2 text-right tabular-nums text-red-700">{f.maxDaysOverdue}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{formatMinorUnits(f.openAmount, f.currency)}</td>
                  <td className="px-4 py-2 text-right tabular-nums text-red-700">{formatMinorUnits(f.overdueAmount, f.currency)}</td>
                  <td className="px-4 py-2 text-slate-600">{dayTr(f.lastPaymentAt)}</td>
                  <td className="px-4 py-2 text-slate-600">{dayTr(f.lastContactAt)}</td>
                  <td className="px-4 py-2 text-slate-600">{LEGAL_STATUS_LABELS[f.legalStatus] ?? f.legalStatus}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <Pagination page={page} pageSize={25} total={query.data.total} onPageChange={setPage} />
        </div>
      )}
    </div>
  );
}
