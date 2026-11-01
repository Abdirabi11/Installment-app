'use client';

import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';

import { ApplyAdvanceDialog } from '../../files/[id]/_components/apply-advance-dialog';

import { customerAdvancesKey, getCustomerAdvances } from '@/lib/advance-api';
import type { AdvanceStatus, CustomerAdvance } from '@/lib/advance-types';
import { describeApiError } from '@/lib/errors';
import { formatMinorUnits } from '@/lib/money-format';
import { canApplyAdvance } from '@/lib/permissions';
import { useAuthStore } from '@/store/auth.store';

const STATUS: Record<AdvanceStatus, { label: string; className: string }> = {
  AVAILABLE: { label: 'Kullanılabilir', className: 'bg-emerald-100 text-emerald-800' },
  USED: { label: 'Kullanıldı', className: 'bg-slate-200 text-slate-600' },
  VOIDED: { label: 'Geçersiz (tahsilat iptal)', className: 'bg-slate-200 text-slate-500' },
};

// The customer's advances (overpayments held on account) — balances the
// engine will actually let a refund or an application draw on, and the
// history of each (GET /customers/:id/advances).
export function AdvancesTab({ customerId }: { customerId: string }) {
  const [applying, setApplying] = useState<CustomerAdvance | null>(null);
  // Applying an advance is ACCOUNTING / GENERAL_MANAGER only (APPLY_ADVANCE).
  const mayApply = canApplyAdvance(useAuthStore((s) => s.user?.role));
  const query = useQuery({ queryKey: customerAdvancesKey(customerId), queryFn: () => getCustomerAdvances(customerId) });

  if (query.isPending) return <p className="text-sm text-slate-500">Yükleniyor…</p>;
  if (query.isError) {
    return (
      <p role="alert" className="text-sm text-red-600">
        {describeApiError(query.error, {}, 'Avanslar yüklenemedi.')}
      </p>
    );
  }
  const { balances, items } = query.data;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap gap-3">
        {balances.length === 0 ? (
          <p className="rounded-md border border-slate-200 bg-white px-4 py-3 text-sm text-slate-600">Kullanılabilir avans bakiyesi yok.</p>
        ) : (
          balances.map((b) => (
            <div key={b.currency} className="rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3">
              <p className="text-xs font-medium uppercase tracking-wide text-emerald-700">Kullanılabilir avans</p>
              <p className="text-lg font-semibold text-emerald-900">{formatMinorUnits(b.available, b.currency)}</p>
            </div>
          ))
        )}
      </div>

      {items.length > 0 && (
        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-3">Tarih</th>
                <th className="px-4 py-3">Kaynak</th>
                <th className="px-4 py-3 text-right">Tutar</th>
                <th className="px-4 py-3 text-right">Kullanılan</th>
                <th className="px-4 py-3 text-right">Kalan</th>
                <th className="px-4 py-3">Durum</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((a) => (
                <tr key={a.id} className={a.status === 'AVAILABLE' ? '' : 'text-slate-500'}>
                  <td className="whitespace-nowrap px-4 py-3">{new Date(a.createdAt).toLocaleDateString('tr-TR')}</td>
                  <td className="px-4 py-3">
                    {a.source ? (
                      <Link href={`/files/${a.source.fileId}`} className="underline-offset-2 hover:underline">
                        {a.source.fileNo} · {a.source.receiptNo}
                      </Link>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-right">{formatMinorUnits(a.amount, a.currency)}</td>
                  <td className="whitespace-nowrap px-4 py-3 text-right">{formatMinorUnits(a.usedAmount, a.currency)}</td>
                  <td className="whitespace-nowrap px-4 py-3 text-right font-medium">{formatMinorUnits(a.available, a.currency)}</td>
                  <td className="px-4 py-3">
                    <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${STATUS[a.status].className}`}>{STATUS[a.status].label}</span>
                  </td>
                  <td className="px-4 py-3 text-right">
                    {mayApply && a.status === 'AVAILABLE' && (
                      <button
                        type="button"
                        onClick={() => setApplying(a)}
                        className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
                      >
                        Uygula
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {applying && (
        <ApplyAdvanceDialog customerId={customerId} currency={applying.currency} preselectedAdvanceId={applying.id} onClose={() => setApplying(null)} />
      )}
    </div>
  );
}
