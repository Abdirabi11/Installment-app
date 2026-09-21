'use client';

import type { FileStatusInput, LegalStatusInput, ReceivableTypeInput } from '@alacak-takip/shared';
import { useQuery } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import Link from 'next/link';
import { useParams } from 'next/navigation';

import { InstallmentPlanTable } from './_components/installment-plan-table';
import { StatementTable } from './_components/statement-table';
import { useStepUp } from '../../_components/step-up-dialog';
import { getApiErrorMessage } from '@/lib/errors';
import { getFile } from '@/lib/file-api';
import { formatMinorUnits } from '@/lib/money-format';
import { getActivePlan } from '@/lib/plan-api';
import { useRealtimeFile } from '@/lib/socket';
import { getStatement } from '@/lib/statement-api';

const TYPE_LABELS: Record<ReceivableTypeInput, string> = {
  TREATMENT: 'Tedavi',
  PRODUCT: 'Ürün',
  SERVICE: 'Hizmet',
  CURRENT_ACCOUNT: 'Cari Hesap',
  CONTRACT: 'Sözleşme',
  OTHER: 'Diğer',
};

const STATUS_LABELS: Record<FileStatusInput, string> = {
  DRAFT: 'Taslak',
  ACTIVE: 'Aktif',
  COMPLETED: 'Tamamlandı',
  WRITTEN_OFF: 'Silindi',
  CANCELLED: 'İptal',
};

const LEGAL_STATUS_LABELS: Record<LegalStatusInput, string> = {
  NONE: 'Yok',
  CANDIDATE: 'Aday',
  TRANSFERRED: 'Devredildi',
  IN_PROCEEDINGS: 'İşlemde',
  RESOLVED: 'Çözüldü',
};

export default function FileDetailPage() {
  const params = useParams<{ id: string }>();
  const fileId = params.id;
  const { requestStepUp, dialog } = useStepUp();

  useRealtimeFile(fileId);

  const fileQuery = useQuery({ queryKey: ['file', fileId], queryFn: () => getFile(fileId) });

  const planQuery = useQuery({
    queryKey: ['plan', fileId],
    queryFn: () => getActivePlan(fileId),
    retry: false,
  });

  const customerId = fileQuery.data?.customerId;
  const statementQuery = useQuery({
    queryKey: ['statement', customerId, fileId],
    queryFn: () => {
      if (!customerId) {
        throw new Error('customerId not yet loaded');
      }
      return getStatement(customerId, fileId);
    },
    enabled: !!customerId,
  });

  if (fileQuery.isPending) {
    return <p className="text-sm text-slate-500">Yükleniyor…</p>;
  }
  if (fileQuery.isError) {
    return (
      <p role="alert" className="text-sm text-red-600">
        {getApiErrorMessage(fileQuery.error, 'Dosya yüklenemedi.')}
      </p>
    );
  }

  const file = fileQuery.data;
  const lastLine = statementQuery.data?.lines[statementQuery.data.lines.length - 1];
  const remainingBalance = lastLine ? lastLine.runningBalance : file.totalAmount;
  const planNotFound = planQuery.isError && isAxiosError(planQuery.error) && planQuery.error.response?.status === 404;

  return (
    <div className="flex flex-col gap-6">
      {dialog}

      <div className="rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-xl font-semibold text-slate-900">{file.fileNo}</h1>
            <p className="mt-1 text-sm text-slate-500">
              {TYPE_LABELS[file.type]} · {file.description ?? 'Açıklama yok'}
            </p>
          </div>
          {file.status === 'ACTIVE' && (
            <Link
              href={`/files/${fileId}/collections/new`}
              className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
            >
              Tahsilat Al
            </Link>
          )}
        </div>

        <dl className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">Durum</dt>
            <dd className="mt-1 text-sm text-slate-900">{STATUS_LABELS[file.status]}</dd>
          </div>
          <div>
            <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">Hukuki Durum</dt>
            <dd className="mt-1 text-sm text-slate-900">{LEGAL_STATUS_LABELS[file.legalStatus]}</dd>
          </div>
          <div>
            <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">Toplam Borç</dt>
            <dd className="mt-1 text-sm text-slate-900">{formatMinorUnits(file.totalAmount, file.currency)}</dd>
          </div>
          <div>
            <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">Kalan Bakiye</dt>
            <dd className="mt-1 text-sm font-semibold text-slate-900">{formatMinorUnits(remainingBalance, file.currency)}</dd>
          </div>
        </dl>
      </div>

      <div className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold text-slate-900">Taksit Planı</h2>
        {planQuery.isPending && <p className="text-sm text-slate-500">Yükleniyor…</p>}
        {planNotFound && <p className="text-sm text-slate-500">Bu dosya için aktif bir taksit planı bulunmuyor.</p>}
        {planQuery.isError && !planNotFound && (
          <p role="alert" className="text-sm text-red-600">
            {getApiErrorMessage(planQuery.error, 'Taksit planı yüklenemedi.')}
          </p>
        )}
        {planQuery.isSuccess && <InstallmentPlanTable plan={planQuery.data} currency={file.currency} />}
      </div>

      <div className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold text-slate-900">Hesap Ekstresi</h2>
        {statementQuery.isPending && <p className="text-sm text-slate-500">Yükleniyor…</p>}
        {statementQuery.isError && (
          <p role="alert" className="text-sm text-red-600">
            {getApiErrorMessage(statementQuery.error, 'Hesap ekstresi yüklenemedi.')}
          </p>
        )}
        {statementQuery.isSuccess && (
          <StatementTable
            lines={statementQuery.data.lines}
            fileId={fileId}
            customerId={file.customerId}
            currency={file.currency}
            requestStepUp={requestStepUp}
          />
        )}
      </div>
    </div>
  );
}
