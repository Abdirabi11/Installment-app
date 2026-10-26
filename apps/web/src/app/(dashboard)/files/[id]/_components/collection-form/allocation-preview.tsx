'use client';

import type { InstallmentRow } from './allocation-model';

import { formatLocalDate } from '@/lib/local-date';
import { formatMinorUnits } from '@/lib/money-format';

type AllocationPreviewProps = {
  rows: InstallmentRow[];
  allocations: ReadonlyArray<{ installmentId: string; amount: bigint }>;
  remainder: bigint;
  currency: string;
  title?: string;
};

// What the posting will do to each installment — computed by the same
// allocate() the server runs, so it only differs if the file changes in
// between (the server's answer then wins and is shown on the receipt).
export function AllocationPreview({ rows, allocations, remainder, currency, title = 'Dağıtım Önizlemesi' }: AllocationPreviewProps) {
  const money = (v: bigint): string => formatMinorUnits(v.toString(), currency);
  const byId = new Map(rows.map((r) => [r.id, r]));

  return (
    <div className="rounded-md border border-slate-200">
      <p className="border-b border-slate-200 bg-slate-50 px-4 py-2 text-sm font-medium text-slate-700">{title}</p>
      {allocations.length === 0 ? (
        <p className="px-4 py-3 text-sm text-slate-500">Hiçbir taksite dağıtılmayacak.</p>
      ) : (
        <table className="min-w-full text-sm">
          <thead className="text-left text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-4 py-2">Taksit</th>
              <th className="px-4 py-2">Vade</th>
              <th className="px-4 py-2 text-right">Önce kalan</th>
              <th className="px-4 py-2 text-right">Ödenen</th>
              <th className="px-4 py-2 text-right">Sonra kalan</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {allocations.map((a) => {
              const row = byId.get(a.installmentId);
              const after = row ? row.remaining - a.amount : null;
              return (
                <tr key={a.installmentId}>
                  <td className="px-4 py-2 font-medium text-slate-800">#{row?.seq ?? '?'}</td>
                  <td className="whitespace-nowrap px-4 py-2 text-slate-600">{row ? formatLocalDate(row.dueDate) : '—'}</td>
                  <td className="whitespace-nowrap px-4 py-2 text-right text-slate-600">{row ? money(row.remaining) : '—'}</td>
                  <td className="whitespace-nowrap px-4 py-2 text-right font-medium text-emerald-700">{money(a.amount)}</td>
                  <td className="whitespace-nowrap px-4 py-2 text-right text-slate-600">
                    {after === null ? '—' : after === 0n ? <span className="text-emerald-700">Kapandı</span> : money(after)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {remainder > 0n && (
        <p className="border-t border-amber-200 bg-amber-50 px-4 py-2 text-sm font-medium text-amber-800">
          Fazla ödeme: {money(remainder)} — hiçbir taksite dağıtılamıyor.
        </p>
      )}
    </div>
  );
}
