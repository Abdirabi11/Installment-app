import { cellText, orderReportRows, reportColumns, rowEmphasis, type ReportTypeInput, type RowEmphasis } from '@alacak-takip/shared';

import { useLookupNames } from '@/lib/lookup-api';
import type { ReportRow } from '@/lib/report-types';

const ROW_CLASS: Record<RowEmphasis, string> = {
  none: '',
  subtotal: 'bg-slate-50 font-medium text-slate-900',
  total: 'bg-slate-100 font-semibold text-slate-900',
};

// Rows differ per report type (reports.repository.ts); the shared report
// columns (@alacak-takip/shared — the same ones the export worker renders
// files with) map each to Turkish headers and formatted cells: ids become
// names, minor units become "405.700,00 ₺", roll-up rows are emphasised.
// An optional per-row action (the aging report's drill-through): rendered
// as a trailing button column on the rows `enabled` accepts.
export type ReportRowAction = { label: string; enabled: (row: ReportRow) => boolean; onSelect: (row: ReportRow) => void };

// Several actions per row are allowed (e.g. aging: Müşterileri Gör + Taksitleri Gör).
export function ReportTable({ reportType, rows, rowActions = [] }: { reportType: ReportTypeInput; rows: ReportRow[]; rowActions?: readonly ReportRowAction[] }) {
  const lookups = useLookupNames();

  if (rows.length === 0) {
    return <p className="text-sm text-slate-500">Seçilen filtreler için veri bulunamadı.</p>;
  }

  const columns = reportColumns(reportType);

  return (
    <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white shadow-sm">
      <table className="min-w-full divide-y divide-slate-200 text-sm">
        <thead className="bg-slate-50 text-xs font-medium text-slate-500">
          <tr>
            {columns.map((col) => (
              <th key={col.key} scope="col" className={`whitespace-nowrap px-4 py-3 ${col.align === 'right' ? 'text-right' : 'text-left'}`}>
                {col.header}
              </th>
            ))}
            {rowActions.length > 0 && (
              <th scope="col" className="px-4 py-3">
                <span className="sr-only">İşlemler</span>
              </th>
            )}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {orderReportRows(reportType, rows, lookups).map((row, index) => {
            const emphasis = rowEmphasis(reportType, row);
            return (
              <tr key={index} className={ROW_CLASS[emphasis]}>
                {columns.map((col) => (
                  <td
                    key={col.key}
                    className={`whitespace-nowrap px-4 py-2 ${emphasis === 'none' ? 'text-slate-700' : ''} ${col.align === 'right' ? 'text-right tabular-nums' : 'text-left'}`}
                  >
                    {cellText(col.cell(row, lookups))}
                  </td>
                ))}
                {rowActions.length > 0 && (
                  <td className="space-x-3 whitespace-nowrap px-4 py-2 text-right">
                    {rowActions.filter((a) => a.enabled(row)).map((a) => (
                      <button key={a.label} type="button" onClick={() => a.onSelect(row)} className="text-blue-700 underline-offset-2 hover:underline">
                        {a.label}
                      </button>
                    ))}
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
