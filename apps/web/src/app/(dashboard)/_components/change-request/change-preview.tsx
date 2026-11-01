import type { ChangeRequestSnapshot, PlanLineDto } from '@alacak-takip/shared';

import { LegalFollowUpBanner } from './legal-banner';

import { formatMinorUnits } from '@/lib/money-format';

// "2026-11-10" → "10.11.2026" (a calendar day, no time zone shift).
export const formatIsoDay = (day: string): string => {
  const [y, m, d] = day.split('-');
  return `${d}.${m}.${y}`;
};

const APPROVAL_TEXT: Readonly<Record<ChangeRequestSnapshot['approval'], { label: string; tone: string; note: string }>> = {
  NEEDS_APPROVAL: { label: 'Onaya gönderilecek', tone: 'bg-amber-100 text-amber-900', note: 'Yetkili onaylayana kadar plan değişmez.' },
  REQUESTER_IS_APPROVER: { label: 'Doğrudan uygulanacak', tone: 'bg-emerald-100 text-emerald-900', note: 'Onay yetkiniz olduğu için talep hemen uygulanır.' },
  WITHIN_FREE_DAYS: { label: 'Doğrudan uygulanacak', tone: 'bg-emerald-100 text-emerald-900', note: 'Vade ertelemesi onaysız sınırın içinde.' },
};

type Row = { seq: number; old: PlanLineDto | undefined; next: PlanLineDto | undefined };

const rowsOf = (oldLines: readonly PlanLineDto[], newLines: readonly PlanLineDto[]): Row[] => {
  const seqs = [...new Set([...oldLines.map((l) => l.seq), ...newLines.map((l) => l.seq)])].sort((a, b) => a - b);
  return seqs.map((seq) => ({ seq, old: oldLines.find((l) => l.seq === seq), next: newLines.find((l) => l.seq === seq) }));
};

// §9 / §25 — what a change does, before anyone commits to it: Mevcut
// Bakiye, Gecikmiş Bakiye, the open lines before and after, the totals and
// the equality check. Used by the request dialog (with the approval label)
// and by the approval screen (snapshot vs current).
export function ChangePreview({ snapshot, currency, showApproval = true }: { snapshot: ChangeRequestSnapshot; currency: string; showApproval?: boolean }) {
  const money = (v: string): string => formatMinorUnits(v, currency);
  const approval = APPROVAL_TEXT[snapshot.approval];
  return (
    <div className="flex flex-col gap-3">
      {snapshot.legalFollowUp && <LegalFollowUpBanner />}
      {showApproval && (
        <p className="flex flex-wrap items-center gap-2 text-sm">
          <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${approval.tone}`}>{approval.label}</span>
          <span className="text-slate-600">{approval.note}</span>
        </p>
      )}
      <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
        <div>
          <dt className="text-xs uppercase tracking-wide text-slate-500">Mevcut Bakiye</dt>
          <dd className="font-semibold text-slate-900">{money(snapshot.currentBalance)}</dd>
        </div>
        <div>
          <dt className="text-xs uppercase tracking-wide text-slate-500">Gecikmiş Bakiye</dt>
          <dd className={`font-semibold ${BigInt(snapshot.overdueBalance) > 0n ? 'text-red-700' : 'text-slate-900'}`}>{money(snapshot.overdueBalance)}</dd>
        </div>
        <div>
          <dt className="text-xs uppercase tracking-wide text-slate-500">Yeni Toplam</dt>
          <dd className="font-semibold text-slate-900">{money(snapshot.newTotal)}</dd>
        </div>
        <div>
          <dt className="text-xs uppercase tracking-wide text-slate-500">Fark</dt>
          <dd className="font-semibold text-slate-900">{BigInt(snapshot.difference) === 0n ? '—' : `− ${money(snapshot.difference)}`}</dd>
        </div>
      </dl>
      <div className="overflow-x-auto rounded-md border border-slate-200">
        <table className="min-w-full divide-y divide-slate-200 text-sm">
          <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-3 py-2">Taksit</th>
              <th className="px-3 py-2">Eski vade</th>
              <th className="px-3 py-2 text-right">Eski tutar</th>
              <th className="px-3 py-2">Yeni vade</th>
              <th className="px-3 py-2 text-right">Yeni tutar</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rowsOf(snapshot.oldLines, snapshot.newLines).map(({ seq, old, next }) => {
              const dateChanged = old && next && old.dueDate !== next.dueDate;
              const amountChanged = old && next && old.amount !== next.amount;
              return (
                <tr key={seq} className={!next ? 'bg-red-50/60 text-slate-400 line-through' : dateChanged || amountChanged ? 'bg-sky-50' : ''}>
                  <td className="px-3 py-2 font-medium text-slate-900">{seq}. taksit</td>
                  <td className="px-3 py-2">{old ? formatIsoDay(old.dueDate) : '—'}</td>
                  <td className="px-3 py-2 text-right">{old ? money(old.amount) : '—'}</td>
                  <td className={`px-3 py-2 ${dateChanged ? 'font-semibold text-sky-800' : ''}`}>{next ? formatIsoDay(next.dueDate) : 'Kaldırıldı'}</td>
                  <td className={`px-3 py-2 text-right ${amountChanged ? 'font-semibold text-sky-800' : ''}`}>{next ? money(next.amount) : '—'}</td>
                </tr>
              );
            })}
          </tbody>
          <tfoot className="bg-slate-50 text-sm font-semibold text-slate-900">
            <tr>
              <td className="px-3 py-2" colSpan={2}>
                Toplam
              </td>
              <td className="px-3 py-2 text-right">{money(snapshot.oldTotal)}</td>
              <td className="px-3 py-2" />
              <td className="px-3 py-2 text-right">{money(snapshot.newTotal)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
      <p className={`text-xs ${snapshot.totalsMatch ? 'text-emerald-700' : 'font-semibold text-red-700'}`}>
        {snapshot.totalsMatch
          ? BigInt(snapshot.difference) === 0n
            ? '✓ Toplam değişmiyor; yalnızca vadeler değişir.'
            : `✓ Yeni toplam, eski toplamdan tam olarak ${money(snapshot.difference)} az.`
          : 'Toplamlar tutmuyor — işlem yapılamaz.'}
      </p>
    </div>
  );
}
