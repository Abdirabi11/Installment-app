'use client';

import type { FileStatusInput } from '@alacak-takip/shared';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';

import { Pagination } from '../../_components/pagination';
import { ReceivableTypeBadge } from '../../_components/receivable-type-badge';
import { searchFiles } from '@/lib/file-api';
import { getApiErrorMessage } from '@/lib/errors';
import { formatMinorUnits } from '@/lib/money-format';
import { canCreateFile } from '@/lib/permissions';
import { useAuthStore } from '@/store/auth.store';

const STATUS_LABELS: Record<FileStatusInput, string> = {
  DRAFT: 'Taslak',
  ACTIVE: 'Aktif',
  COMPLETED: 'Tamamlandı',
  WRITTEN_OFF: 'Silindi',
  CANCELLED: 'İptal',
};

export function FilesTab({ customerId }: { customerId: string }) {
  const role = useAuthStore((s) => s.user?.role);
  const [page, setPage] = useState(1);
  const pageSize = 10;

  const query = useQuery({
    queryKey: ['files', { customerId, page, pageSize }],
    queryFn: () => searchFiles({ customerId, page, pageSize }),
  });

  return (
    <div className="flex flex-col gap-4">
      {canCreateFile(role) && (
        <div className="flex justify-end">
          <Link
            href={`/customers/${customerId}/files/new`}
            className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
          >
            Yeni Alacak Dosyası
          </Link>
        </div>
      )}

      {query.isPending && <p className="text-sm text-slate-500">Yükleniyor…</p>}
      {query.isError && (
        <p role="alert" className="text-sm text-red-600">
          {getApiErrorMessage(query.error, 'Alacak dosyaları yüklenemedi.')}
        </p>
      )}

      {query.isSuccess && (
        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-3">Dosya No</th>
                <th className="px-4 py-3">Tür</th>
                <th className="px-4 py-3">Toplam Tutar</th>
                <th className="px-4 py-3">Peşinat</th>
                <th className="px-4 py-3">Durum</th>
                <th className="px-4 py-3">Açılış</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {query.data.items.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-6 text-center text-slate-500">
                    Kayıt bulunamadı.
                  </td>
                </tr>
              ) : (
                query.data.items.map((file) => (
                  <tr key={file.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3 font-medium text-slate-900">
                      <Link href={`/files/${file.id}`} className="underline-offset-2 hover:underline">
                        {file.fileNo}
                      </Link>
                    </td>
                    <td className="px-4 py-3">
                      <ReceivableTypeBadge type={file.type} />
                    </td>
                    <td className="px-4 py-3 text-slate-700">{formatMinorUnits(file.totalAmount, file.currency)}</td>
                    <td className="px-4 py-3 text-slate-700">{formatMinorUnits(file.downPayment, file.currency)}</td>
                    <td className="px-4 py-3 text-slate-500">{STATUS_LABELS[file.status]}</td>
                    <td className="px-4 py-3 text-slate-500">{new Date(file.openedAt).toLocaleDateString('tr-TR')}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
          <Pagination page={query.data.page} pageSize={query.data.pageSize} total={query.data.total} onPageChange={setPage} />
        </div>
      )}
    </div>
  );
}
