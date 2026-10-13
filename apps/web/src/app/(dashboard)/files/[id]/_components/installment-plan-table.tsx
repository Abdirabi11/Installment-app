import type { InstallmentStatusValue, Plan } from '@/lib/plan-types';
import { formatMinorUnits } from '@/lib/money-format';

const STATUS_LABELS: Record<InstallmentStatusValue, string> = {
  PENDING: 'Bekliyor',
  DUE_TODAY: 'Bugün Vadeli',
  PAID: 'Ödendi',
  PAID_EARLY: 'Erken Ödendi',
  PARTIAL: 'Kısmi Ödendi',
  PARTIAL_OVERDUE: 'Kısmi Gecikmiş',
  OVERDUE: 'Gecikmiş',
  CANCELLED: 'İptal',
};

const STATUS_STYLES: Record<InstallmentStatusValue, string> = {
  PENDING: 'bg-slate-100 text-slate-700',
  DUE_TODAY: 'bg-amber-100 text-amber-800',
  PAID: 'bg-emerald-100 text-emerald-800',
  PAID_EARLY: 'bg-emerald-100 text-emerald-800',
  PARTIAL: 'bg-sky-100 text-sky-800',
  PARTIAL_OVERDUE: 'bg-orange-100 text-orange-800',
  OVERDUE: 'bg-red-100 text-red-800',
  CANCELLED: 'bg-slate-100 text-slate-400',
};

export function InstallmentPlanTable({ plan, currency }: { plan: Plan; currency: string }) {
  return (
    <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
      <table className="min-w-full divide-y divide-slate-200 text-sm">
        <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
          <tr>
            <th className="px-4 py-3">#</th>
            <th className="px-4 py-3">Vade Tarihi</th>
            <th className="px-4 py-3">Tutar</th>
            <th className="px-4 py-3">Ödenen</th>
            <th className="px-4 py-3">Kalan</th>
            <th className="px-4 py-3">Durum</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {plan.installments.map((installment) => {
            // §8.1 Devreden Bakiye: an underpaid installment's remainder is
            // owed with a later one. The ledger is unchanged — this only
            // shows where each lira is now owed, so the Kalan column still
            // sums to the file's open balance.
            const carriedOut = BigInt(installment.carriedOut);
            const carriedIn = BigInt(installment.carriedIn);
            const isCarried = carriedOut > 0n;
            const owed = BigInt(installment.amount) + carriedIn;
            const remaining = BigInt(installment.amount) - BigInt(installment.paidAmount) + carriedIn - carriedOut;
            return (
              <tr key={installment.id}>
                <td className="px-4 py-2 text-slate-500">{installment.seq}</td>
                <td className="px-4 py-2 text-slate-700">{new Date(installment.dueDate).toLocaleDateString('tr-TR')}</td>
                <td className="px-4 py-2 text-slate-900">
                  {formatMinorUnits(owed.toString(), currency)}
                  {carriedIn > 0n && (
                    <span className="block text-xs text-violet-700">
                      {formatMinorUnits(installment.amount, currency)} + {formatMinorUnits(installment.carriedIn, currency)} devreden
                    </span>
                  )}
                </td>
                <td className="px-4 py-2 text-slate-500">{formatMinorUnits(installment.paidAmount, currency)}</td>
                <td className="px-4 py-2 text-slate-500">
                  {formatMinorUnits(remaining.toString(), currency)}
                  {isCarried && (
                    <span className="block text-xs text-violet-700">
                      {formatMinorUnits(installment.carriedOut, currency)} → {installment.carriedToSeq}. taksite devredildi
                    </span>
                  )}
                </td>
                <td className="px-4 py-2">
                  {isCarried ? (
                    <span
                      className="rounded-full bg-violet-100 px-2.5 py-0.5 text-xs font-medium text-violet-800"
                      title={
                        installment.carriedDueDate
                          ? `Kalan tutar ${new Date(installment.carriedDueDate).toLocaleDateString('tr-TR')} vadeli ${installment.carriedToSeq}. taksitle birlikte tahsil edilecek.`
                          : undefined
                      }
                    >
                      Devredildi
                    </span>
                  ) : (
                    <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${STATUS_STYLES[installment.status]}`}>
                      {STATUS_LABELS[installment.status]}
                    </span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
