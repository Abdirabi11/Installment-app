'use client';

import { useEffect, useRef } from 'react';

import type { InstallmentRow } from './allocation-model';

import { formatLocalDate } from '@/lib/local-date';
import { formatMinorUnits } from '@/lib/money-format';

type TargetedWarningModalProps = {
  target: InstallmentRow | undefined;
  olderOverdue: InstallmentRow[];
  currency: string;
  pending: boolean;
  onConfirm: () => void; // post anyway, with targetedAcknowledged
  onSwitchToAuto: () => void;
  onCancel: () => void;
};

// §9 WARN_OLDER_OVERDUE_EXISTS: a TARGETED payment would leave older,
// already-overdue installments unpaid. Allowed — the customer may insist —
// but only as a deliberate choice, recorded on the audit row
// (targetedAcknowledged). The safer path, AUTO (oldest first), is offered
// as a real alternative, not just "cancel".
export function TargetedWarningModal({ target, olderOverdue, currency, pending, onConfirm, onSwitchToAuto, onCancel }: TargetedWarningModalProps) {
  const confirmRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    confirmRef.current?.focus();
  }, []);
  const money = (v: bigint): string => formatMinorUnits(v.toString(), currency);
  const overdueTotal = olderOverdue.reduce((s, r) => s + r.remaining, 0n);

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 p-4">
      <div role="dialog" aria-modal="true" aria-labelledby="targeted-warning-title" className="w-full max-w-lg rounded-lg bg-white p-6 shadow-lg">
        <h2 id="targeted-warning-title" className="text-lg font-semibold text-amber-800">
          Daha eski gecikmiş taksitler var
        </h2>
        <p className="mt-2 text-sm text-slate-600">
          Bu tahsilat <strong>#{target?.seq ?? '?'}</strong> numaralı taksite{target ? ` (vade ${formatLocalDate(target.dueDate)})` : ''}{' '}
          yönlendiriliyor. Aşağıdaki taksitler daha önce vadesi geçmiş olduğu halde ödenmemiş kalacak ve gecikmeleri devam edecek:
        </p>

        {olderOverdue.length > 0 ? (
          <table className="mt-3 w-full text-sm">
            <thead className="text-left text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="py-1">Taksit</th>
                <th className="py-1">Vade</th>
                <th className="py-1 text-right">Kalan</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {olderOverdue.map((r) => (
                <tr key={r.id}>
                  <td className="py-1.5 font-medium text-slate-800">#{r.seq}</td>
                  <td className="py-1.5 text-red-700">{formatLocalDate(r.dueDate)}</td>
                  <td className="py-1.5 text-right text-slate-700">{money(r.remaining)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={2} className="pt-2 text-right text-xs font-medium text-slate-500">
                  Toplam gecikmiş
                </td>
                <td className="pt-2 text-right font-semibold text-red-700">{money(overdueTotal)}</td>
              </tr>
            </tfoot>
          </table>
        ) : (
          <p className="mt-3 text-sm text-slate-500">(Sunucu, taksitler bu arada değiştiği için bu uyarıyı verdi.)</p>
        )}

        <p className="mt-3 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800">
          Devam ederseniz bu tercih, adınızla birlikte denetim kaydına yazılır.
        </p>

        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button
            type="button"
            onClick={onCancel}
            disabled={pending}
            className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
          >
            Vazgeç
          </button>
          <button
            type="button"
            onClick={onSwitchToAuto}
            disabled={pending}
            className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-900 hover:bg-slate-50 disabled:opacity-60"
          >
            Otomatik dağıtıma geç (en eskiden)
          </button>
          <button
            ref={confirmRef}
            type="button"
            onClick={onConfirm}
            disabled={pending}
            className="rounded-md bg-amber-600 px-4 py-2 text-sm font-medium text-white hover:bg-amber-700 disabled:opacity-60"
          >
            {pending ? 'Kaydediliyor…' : 'Anladım, hedefli kaydet'}
          </button>
        </div>
      </div>
    </div>
  );
}
