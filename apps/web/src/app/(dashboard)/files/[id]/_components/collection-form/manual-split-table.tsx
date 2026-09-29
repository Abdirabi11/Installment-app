'use client';

import type { InstallmentRow, ManualState } from './allocation-model';

import { formatLocalDate } from '@/lib/local-date';
import { formatMinorUnits } from '@/lib/money-format';
import { minorUnitsToInputValue } from '@/lib/money-input';

type ManualSplitTableProps = {
  rows: InstallmentRow[]; // open installments only
  inputs: Readonly<Record<string, string>>;
  manual: ManualState;
  amount: bigint | null; // the collection amount, when valid
  currency: string;
  onChange: (installmentId: string, value: string) => void;
};

// MANUAL mode (§9): the agent decides exactly how much goes to which
// installment. One input per open installment — so an installment cannot
// be chosen twice — with the live total against the collection amount
// (INV-2: they must be equal) and each row checked against what is still
// owed on it (INV-3).
export function ManualSplitTable({ rows, inputs, manual, amount, currency, onChange }: ManualSplitTableProps) {
  const money = (v: bigint): string => formatMinorUnits(v.toString(), currency);
  const difference = amount === null ? null : amount - manual.total;

  // "Fill the rest": put whatever is still undistributed on this row, capped
  // at what the installment still owes.
  const fillRest = (row: InstallmentRow): void => {
    if (difference === null) return;
    const current = manual.splits.find((s) => s.installmentId === row.id)?.amount ?? 0n;
    const room = row.remaining - current;
    const add = difference < room ? difference : room;
    if (add > 0n) onChange(row.id, minorUnitsToInputValue(current + add));
  };

  return (
    <div className="mt-3 overflow-hidden rounded-md border border-slate-200">
      <table className="min-w-full divide-y divide-slate-200 text-sm">
        <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
          <tr>
            <th className="px-3 py-2">Taksit</th>
            <th className="px-3 py-2">Vade</th>
            <th className="px-3 py-2 text-right">Kalan</th>
            <th className="px-3 py-2 text-right">Bu tahsilattan</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map((row) => {
            const issue = manual.issues[row.id];
            return (
              <tr key={row.id} className={row.overdue ? 'bg-red-50/40' : ''}>
                <td className="px-3 py-2 font-medium text-slate-800">#{row.seq}</td>
                <td className="whitespace-nowrap px-3 py-2 text-slate-600">
                  {formatLocalDate(row.dueDate)}
                  {row.overdue && <span className="ml-2 rounded bg-red-100 px-1.5 py-0.5 text-xs font-medium text-red-700">Gecikmiş</span>}
                </td>
                <td className="whitespace-nowrap px-3 py-2 text-right text-slate-700">{money(row.remaining)}</td>
                <td className="px-3 py-2">
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => fillRest(row)}
                      disabled={difference === null || difference <= 0n}
                      className="whitespace-nowrap text-xs text-slate-500 underline-offset-2 hover:text-slate-900 hover:underline disabled:invisible"
                    >
                      Kalanı yaz
                    </button>
                    <input
                      inputMode="decimal"
                      aria-label={`Taksit ${row.seq} için tutar`}
                      aria-invalid={issue !== undefined}
                      placeholder="0,00"
                      value={inputs[row.id] ?? ''}
                      onChange={(e) => onChange(row.id, e.target.value)}
                      className={`w-32 rounded-md border px-2 py-1.5 text-right ${
                        issue ? 'border-red-400 focus:ring-red-400' : 'border-slate-300 focus:border-slate-500 focus:ring-slate-500'
                      } focus:outline-none focus:ring-1`}
                    />
                  </div>
                  {issue && (
                    <p className="mt-1 text-right text-xs text-red-600">
                      {issue.kind === 'INVALID' ? 'Geçerli bir tutar girin.' : `En fazla ${money(issue.remaining)} yazılabilir.`}
                    </p>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
        <tfoot className="bg-slate-50 text-sm">
          <tr>
            <td colSpan={3} className="px-3 py-2 text-right font-medium text-slate-700">
              Dağıtılan / Tahsilat tutarı
            </td>
            <td className="px-3 py-2 text-right font-semibold text-slate-900">
              {money(manual.total)} / {amount === null ? '—' : money(amount)}
            </td>
          </tr>
          {difference !== null && difference !== 0n && (
            <tr>
              <td colSpan={4} className="px-3 py-2 text-right text-sm font-medium text-amber-700">
                {difference > 0n ? `Dağıtılacak ${money(difference)} kaldı.` : `Tahsilat tutarını ${money(-difference)} aşıyor.`}
              </td>
            </tr>
          )}
        </tfoot>
      </table>
    </div>
  );
}
