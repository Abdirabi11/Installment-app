'use client';

import type { FileStatusInput, LegalStatusInput } from '@alacak-takip/shared';
import { useQuery } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';

import { BackButton } from '../../_components/back-button';
import { LegalFollowUpBanner } from '../../_components/change-request/legal-banner';
import { ReceivableTypeBadge } from '../../_components/receivable-type-badge';
import { ApplyAdvanceButton } from './_components/apply-advance-button';
import { CancelFileButton } from './_components/cancel-file-button';
import { ChangeRequestMenu } from './_components/change-request/change-request-menu';
import { PendingRequestBanner } from './_components/change-request/pending-request-banner';
import { FileHistory } from './_components/file-history';
import { InstallmentPlanTable } from './_components/installment-plan-table';
import { RefundButton } from './_components/refund-dialog';
import { StatementTable } from './_components/statement-table';
import { listFileChangeRequests } from '@/lib/change-request-api';
import { getApiErrorMessage } from '@/lib/errors';
import { getFile } from '@/lib/file-api';
import { formatMinorUnits } from '@/lib/money-format';
import { getActivePlan, listPlanVersions } from '@/lib/plan-api';
import { useRealtimeFile } from '@/lib/socket';
import { getStatement } from '@/lib/statement-api';
import { canApplyAdvance, canSeeCancelFile, canSeeIssueRefund } from '@/lib/permissions';
import { useAuthStore } from '@/store/auth.store';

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
  const role = useAuthStore((st) => st.user?.role);

  useRealtimeFile(fileId);

  const fileQuery = useQuery({ queryKey: ['file', fileId], queryFn: () => getFile(fileId) });

  const planQuery = useQuery({
    queryKey: ['plan', fileId],
    queryFn: () => getActivePlan(fileId),
    retry: false,
  });

  // Change requests and plan versions (§24, §25): the pending banner, the
  // İşlemler menu and the Dosya Geçmişi section.
  const requestsQuery = useQuery({ queryKey: ['file-change-requests', fileId], queryFn: () => listFileChangeRequests(fileId) });
  const historyQuery = useQuery({ queryKey: ['file-history', fileId], queryFn: () => listPlanVersions(fileId) });
  const [notice, setNotice] = useState<string | null>(null);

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
      <div className="flex flex-col gap-4">
        <BackButton fallbackHref="/files" />
        <p role="alert" className="text-sm text-red-600">
          {getApiErrorMessage(fileQuery.error, 'Dosya yüklenemedi.')}
        </p>
      </div>
    );
  }

  const file = fileQuery.data;
  // What is still owed = the unpaid part of the active plan's installments.
  // Not the statement's last running balance: plan activation writes no DEBT
  // ledger line, so a file's statement starts at 0 and runs negative with
  // every payment (−150.00 after paying 150 of 600). Until the ledger
  // records the debt, the installments are the source of truth here.
  const remainingBalance = planQuery.data
    ? planQuery.data.installments.reduce((sum, i) => sum + (BigInt(i.amount) - BigInt(i.paidAmount)), 0n).toString()
    : file.totalAmount;
  const planNotFound = planQuery.isError && isAxiosError(planQuery.error) && planQuery.error.response?.status === 404;
  const pending = requestsQuery.data?.find((r) => r.status === 'PENDING');
  const inLegalFollowUp = file.legalStatus === 'TRANSFERRED' || file.legalStatus === 'IN_PROCEEDINGS';

  return (
    <div className="flex flex-col gap-6">
      <BackButton fallbackHref="/files" />

      <div className="rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-xl font-semibold text-slate-900">
              {file.fileNo}
              <span className="mx-2 font-normal text-slate-300" aria-hidden="true">
                ·
              </span>
              <Link href={`/customers/${file.customerId}`} className="underline-offset-2 hover:underline">
                {file.customerName}
              </Link>
            </h1>
            <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-slate-500">
              <ReceivableTypeBadge type={file.type} />
              <span>{file.description ?? 'Açıklama yok'}</span>
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <ChangeRequestMenu
              file={file}
              plan={planQuery.data}
              hasPending={pending !== undefined}
              onDone={(message) => {
                setNotice(message);
                void requestsQuery.refetch();
                void historyQuery.refetch();
              }}
            />
            {canSeeCancelFile(role, file.status) && <CancelFileButton file={file} />}
            {canSeeIssueRefund(role) && <RefundButton file={file} />}
            {canApplyAdvance(role) && <ApplyAdvanceButton file={file} />}
            {file.status === 'ACTIVE' && (
              <Link
                href={`/files/${fileId}/collections/new`}
                className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
              >
                Tahsilat Al
              </Link>
            )}
          </div>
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

      {inLegalFollowUp && <LegalFollowUpBanner />}
      {notice && (
        <p role="status" className="flex items-center justify-between rounded-md bg-emerald-50 px-4 py-2 text-sm text-emerald-800">
          {notice}
          <button type="button" onClick={() => setNotice(null)} className="text-xs font-medium underline-offset-2 hover:underline">
            Kapat
          </button>
        </p>
      )}
      {pending && <PendingRequestBanner request={pending} currency={file.currency} />}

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
          <StatementTable lines={statementQuery.data.lines} file={file} />
        )}
      </div>

      <div className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold text-slate-900">Dosya Geçmişi</h2>
        {(historyQuery.isPending || requestsQuery.isPending) && <p className="text-sm text-slate-500">Yükleniyor…</p>}
        {(historyQuery.isError || requestsQuery.isError) && (
          <p role="alert" className="text-sm text-red-600">
            {getApiErrorMessage(historyQuery.error ?? requestsQuery.error, 'Dosya geçmişi yüklenemedi.')}
          </p>
        )}
        {historyQuery.isSuccess && requestsQuery.isSuccess && <FileHistory versions={historyQuery.data} requests={requestsQuery.data} currency={file.currency} />}
      </div>
    </div>
  );
}
