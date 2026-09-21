'use client';

import { CancelCollectionButton } from './cancel-collection-button';
import { IssueRefundButton } from './issue-refund-button';
import { canSeeCancelCollection, canSeeIssueRefund } from '@/lib/permissions';
import { formatMinorUnits } from '@/lib/money-format';
import type { StatementEntryType, StatementLine } from '@/lib/statement-types';
import { useAuthStore } from '@/store/auth.store';

const ENTRY_TYPE_LABELS: Record<StatementEntryType, string> = {
  DEBT: 'Borç',
  COLLECTION: 'Tahsilat',
  REFUND: 'İade',
  WRITE_OFF: 'Silinen Borç',
  DISCOUNT: 'İndirim',
  ADVANCE_IN: 'Alacak (Fazla Ödeme)',
  ADVANCE_APPLIED: 'Alacak Kullanımı',
  REVERSAL: 'Ters Kayıt (İptal)',
};

type StatementTableProps = {
  lines: StatementLine[];
  fileId: string;
  customerId: string;
  currency: string;
  requestStepUp: () => Promise<void>;
};

export function StatementTable({ lines, fileId, customerId, currency, requestStepUp }: StatementTableProps) {
  const role = useAuthStore((s) => s.user?.role);

  // A cancelled collection's original ledger row is never removed (INV-4)
  // — its reversal is a distinct row whose sourceId is the SAME
  // collectionId, entryType REVERSAL. That's the only way this view can
  // tell "already cancelled" apart from "still active" without a
  // dedicated boolean on the statement DTO.
  const cancelledCollectionIds = new Set(
    lines.filter((l) => l.entryType === 'REVERSAL' && l.sourceType === 'Collection').map((l) => l.sourceId),
  );

  return (
    <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
      <table className="min-w-full divide-y divide-slate-200 text-sm">
        <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
          <tr>
            <th className="px-4 py-3">Tarih</th>
            <th className="px-4 py-3">Tür</th>
            <th className="px-4 py-3">Açıklama</th>
            <th className="px-4 py-3">Borç</th>
            <th className="px-4 py-3">Alacak</th>
            <th className="px-4 py-3">Bakiye</th>
            <th className="px-4 py-3" />
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {lines.length === 0 ? (
            <tr>
              <td colSpan={7} className="px-4 py-6 text-center text-slate-500">
                Kayıt bulunamadı.
              </td>
            </tr>
          ) : (
            lines.map((line) => {
              const isCollection = line.entryType === 'COLLECTION' && line.sourceType === 'Collection';
              const isCancellable = isCollection && !cancelledCollectionIds.has(line.sourceId);
              const isRefundable = line.entryType === 'ADVANCE_IN';

              return (
                <tr key={line.id}>
                  <td className="px-4 py-2 text-slate-500">{new Date(line.entryDate).toLocaleDateString('tr-TR')}</td>
                  <td className="px-4 py-2 text-slate-700">{ENTRY_TYPE_LABELS[line.entryType]}</td>
                  <td className="px-4 py-2 text-slate-500">{line.description}</td>
                  <td className="px-4 py-2 text-slate-900">{BigInt(line.debit) > 0n ? formatMinorUnits(line.debit, currency) : '—'}</td>
                  <td className="px-4 py-2 text-slate-900">{BigInt(line.credit) > 0n ? formatMinorUnits(line.credit, currency) : '—'}</td>
                  <td className="px-4 py-2 font-medium text-slate-900">{formatMinorUnits(line.runningBalance, currency)}</td>
                  <td className="px-4 py-2 text-right">
                    {isCancellable && canSeeCancelCollection(role) && (
                      <CancelCollectionButton collectionId={line.sourceId} fileId={fileId} requestStepUp={requestStepUp} />
                    )}
                    {isRefundable && canSeeIssueRefund(role) && (
                      <IssueRefundButton
                        customerId={customerId}
                        fileId={fileId}
                        currency={currency}
                        suggestedAmount={line.credit}
                        requestStepUp={requestStepUp}
                      />
                    )}
                  </td>
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
}
