'use client';

import type { DocumentTypeInput } from '@alacak-takip/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';

import { Pagination } from '../../_components/pagination';
import { DocumentUpload } from './document-upload';
import { getDocumentDownloadUrl, searchDocuments } from '@/lib/document-api';
import { getApiErrorMessage } from '@/lib/errors';

const TYPE_LABELS: Record<DocumentTypeInput, string> = {
  CONTRACT: 'Sözleşme',
  TREATMENT_PLAN: 'Tedavi Planı',
  INVOICE: 'Fatura',
  ID_CARD: 'Kimlik',
  PASSPORT: 'Pasaport',
  PROMISSORY_NOTE: 'Senet',
  PAYMENT_UNDERTAKING: 'Ödeme Taahhüdü',
  RECEIPT: 'Makbuz',
  LEGAL_DOC: 'Hukuki Belge',
  OTHER: 'Diğer',
};

const formatSize = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

export function DocumentsTab({ customerId }: { customerId: string }) {
  const [page, setPage] = useState(1);
  const pageSize = 10;

  const query = useQuery({
    queryKey: ['documents', { customerId, page, pageSize }],
    queryFn: () => searchDocuments({ customerId, page, pageSize }),
  });

  // §18/§37: every download issues a fresh short-lived (5 min) signed URL
  // and is audited server-side — never a stored/reused URL.
  const downloadMutation = useMutation({
    mutationFn: getDocumentDownloadUrl,
    onSuccess: (result) => {
      window.open(result.downloadUrl, '_blank', 'noopener,noreferrer');
    },
  });

  return (
    <div className="flex flex-col gap-4">
      <DocumentUpload customerId={customerId} typeLabels={TYPE_LABELS} />
      {query.isPending && <p className="text-sm text-slate-500">Yükleniyor…</p>}
      {query.isError && (
        <p role="alert" className="text-sm text-red-600">
          {getApiErrorMessage(query.error, 'Belgeler yüklenemedi.')}
        </p>
      )}
      {downloadMutation.isError && (
        <p role="alert" className="text-sm text-red-600">
          {getApiErrorMessage(downloadMutation.error, 'İndirme bağlantısı alınamadı.')}
        </p>
      )}

      {query.isSuccess && (
        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-3">Dosya Adı</th>
                <th className="px-4 py-3">Tür</th>
                <th className="px-4 py-3">Boyut</th>
                <th className="px-4 py-3">Yüklenme Tarihi</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {query.data.items.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-6 text-center text-slate-500">
                    Kayıt bulunamadı.
                  </td>
                </tr>
              ) : (
                query.data.items.map((doc) => (
                  <tr key={doc.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3 font-medium text-slate-900">{doc.fileName}</td>
                    <td className="px-4 py-3 text-slate-500">{TYPE_LABELS[doc.type]}</td>
                    <td className="px-4 py-3 text-slate-500">{formatSize(doc.sizeBytes)}</td>
                    <td className="px-4 py-3 text-slate-500">{new Date(doc.uploadedAt).toLocaleDateString('tr-TR')}</td>
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => downloadMutation.mutate(doc.id)}
                        disabled={downloadMutation.isPending}
                        className="text-sm font-medium text-slate-900 underline-offset-2 hover:underline disabled:opacity-50"
                      >
                        İndir
                      </button>
                    </td>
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
