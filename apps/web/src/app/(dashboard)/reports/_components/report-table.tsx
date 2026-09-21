import type { ReportRow } from '@/lib/report-types';

const formatCell = (value: unknown): string => {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value)) {
    return new Date(value).toLocaleDateString('tr-TR');
  }
  return String(value);
};

// Every report row (reports.repository.ts) is a flat object with different
// keys per report type — mirrors the backend's own export renderer
// philosophy (exports/renderers.ts: "one column-from-keys renderer covers
// all of them") rather than five bespoke table components.
export function ReportTable({ rows }: { rows: ReportRow[] }) {
  if (rows.length === 0) {
    return <p className="text-sm text-slate-500">Seçilen filtreler için veri bulunamadı.</p>;
  }

  const columns = Object.keys(rows[0] as ReportRow);

  return (
    <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white shadow-sm">
      <table className="min-w-full divide-y divide-slate-200 text-sm">
        <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
          <tr>
            {columns.map((col) => (
              <th key={col} className="whitespace-nowrap px-4 py-3">
                {col}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map((row, index) => (
            <tr key={index}>
              {columns.map((col) => (
                <td key={col} className="whitespace-nowrap px-4 py-2 text-slate-700">
                  {formatCell(row[col])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
