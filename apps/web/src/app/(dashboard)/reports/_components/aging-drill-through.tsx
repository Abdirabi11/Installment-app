import { AGING_BUCKET_LABELS, formatCount, formatDateTr, formatMinorUnits } from '@alacak-takip/shared';
import { useInfiniteQuery } from '@tanstack/react-query';
import Link from 'next/link';

import { getApiErrorMessage } from '@/lib/errors';
import { useLookupNames } from '@/lib/lookup-api';
import { getAgingDrillThrough } from '@/lib/report-api';

const PAGE_SIZE = 50;

export type AgingCell = { branchId: string | null; bucket: string; receivableType?: 'TEDAVI' | 'ORTODONTI' | null };

// §30 "drill-through per row": the installments behind one branch+bucket
// cell of the aging report, most overdue first. The endpoint is paginated
// (a CRITICAL bucket across all branches can hold thousands of rows), so
// the list grows a page at a time with "Daha Fazla Yükle" rather than
// fetching everything up front.
export function AgingDrillThrough({ cell, onClose }: { cell: AgingCell; onClose: () => void }) {
  const lookups = useLookupNames();

  const feed = useInfiniteQuery({
    queryKey: ['report', 'aging-drill-through', cell, PAGE_SIZE],
    queryFn: ({ pageParam }) =>
      getAgingDrillThrough({
        bucket: cell.bucket,
        ...(cell.branchId ? { branchId: cell.branchId } : {}),
        ...(cell.receivableType ? { receivableType: cell.receivableType } : {}),
        page: pageParam,
        pageSize: PAGE_SIZE,
      }),
    initialPageParam: 1,
    getNextPageParam: (last) => (last.page * last.pageSize < last.total ? last.page + 1 : undefined),
  });

  const items = feed.data?.pages.flatMap((p) => p.items) ?? [];
  const total = feed.data?.pages[0]?.total ?? 0;
  const branchLabel = cell.branchId ? (lookups.branchName(cell.branchId) ?? 'Şube') : 'Tüm Şubeler';

  return (
    <section className="rounded-lg border border-slate-200 bg-white shadow-sm" aria-label="Gecikme grubu detayı">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3">
        <h2 className="text-sm font-semibold text-slate-900">
          {branchLabel} · {AGING_BUCKET_LABELS[cell.bucket] ?? cell.bucket}
          {feed.isSuccess && <span className="ml-2 font-normal text-slate-500">({formatCount(total)} taksit)</span>}
        </h2>
        <button type="button" onClick={onClose} className="text-sm text-slate-500 hover:text-slate-800">
          Kapat
        </button>
      </div>

      {feed.isPending && <p className="px-4 py-3 text-sm text-slate-500">Yükleniyor…</p>}
      {feed.isError && (
        <p role="alert" className="px-4 py-3 text-sm text-red-600">
          {getApiErrorMessage(feed.error, 'Taksitler yüklenemedi.')}
        </p>
      )}
      {feed.isSuccess && items.length === 0 && <p className="px-4 py-3 text-sm text-slate-500">Bu grupta gecikmiş taksit yok.</p>}

      {items.length > 0 && (
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50 text-xs font-medium text-slate-500">
              <tr>
                <th scope="col" className="px-4 py-2 text-left">Müşteri</th>
                <th scope="col" className="px-4 py-2 text-left">Vade</th>
                <th scope="col" className="px-4 py-2 text-right">Gecikme (gün)</th>
                <th scope="col" className="px-4 py-2 text-right">Gecikmiş Tutar</th>
                <th scope="col" className="px-4 py-2 text-right"><span className="sr-only">Dosya</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700">
              {items.map((row) => (
                <tr key={row.installmentId}>
                  <td className="whitespace-nowrap px-4 py-2">{row.customerName}</td>
                  <td className="whitespace-nowrap px-4 py-2">{formatDateTr(new Date(row.dueDate))}</td>
                  <td className="whitespace-nowrap px-4 py-2 text-right tabular-nums">{formatCount(row.daysOverdue)}</td>
                  <td className="whitespace-nowrap px-4 py-2 text-right tabular-nums">{formatMinorUnits(row.overdueAmount, 'TRY')}</td>
                  <td className="whitespace-nowrap px-4 py-2 text-right">
                    <Link href={`/files/${row.fileId}`} className="text-blue-700 underline-offset-2 hover:underline">
                      Dosyaya git
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {feed.isSuccess && items.length > 0 && (
        <div className="flex items-center justify-between gap-2 border-t border-slate-200 px-4 py-3 text-sm text-slate-500">
          <span>
            {formatCount(items.length)} / {formatCount(total)} gösteriliyor
          </span>
          {feed.hasNextPage && (
            <button
              type="button"
              onClick={() => void feed.fetchNextPage()}
              disabled={feed.isFetchingNextPage}
              className="rounded-md border border-slate-300 px-4 py-1.5 font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {feed.isFetchingNextPage ? 'Yükleniyor…' : 'Daha Fazla Yükle'}
            </button>
          )}
        </div>
      )}
      {feed.isFetchNextPageError && (
        <p role="alert" className="px-4 pb-3 text-sm text-red-600">
          {getApiErrorMessage(feed.error, 'Sonraki sayfa yüklenemedi.')}
        </p>
      )}
    </section>
  );
}
