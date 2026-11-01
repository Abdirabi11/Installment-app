'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useMemo, useState } from 'react';

import { buildRows, useServerToday, type InstallmentRow } from '../../_components/collection-form/allocation-model';
import { CollectionForm } from '../../_components/collection-form/collection-form';
import { CollectionReceipt } from '../../_components/collection-form/collection-receipt';
import { useConfirmationStep } from '../../../../_components/confirm-action-dialog';

import { invalidateAfterCollectionChange, postCollection } from '@/lib/collection-api';
import { COLLECTION_ERROR_MESSAGES } from '@/lib/collection-errors';
import type { CollectionDto } from '@/lib/collection-types';
import { describeApiError } from '@/lib/errors';
import { getFile } from '@/lib/file-api';
import { useIdempotencyKey } from '@/lib/idempotency';
import { formatMinorUnits } from '@/lib/money-format';
import { getActivePlan } from '@/lib/plan-api';

type Receipt = { collection: CollectionDto; rows: InstallmentRow[]; disposition: 'ADVANCE' | 'OFFSET' | 'REFUND' | null };

// §9 / Sprint 4 — posting a collection (the form itself: collection-form/).
//
// One Idempotency-Key per intended posting (INV-13): reused for every retry
// of it — a double-click, a network retry, the resubmit after the TARGETED
// acknowledgement or after choosing a remainder disposition — and renewed
// only once the posting has succeeded, for "Yeni Tahsilat".
export default function NewCollectionPage() {
  const { id: fileId } = useParams<{ id: string }>();
  const queryClient = useQueryClient();
  const { key: idempotencyKey, renew } = useIdempotencyKey();
  // An OFFSET remainder applies the overpayment to another file as an
  // advance: a high-risk action, confirmed with the user's password.
  const { confirm, dialog: confirmationDialog } = useConfirmationStep();
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [formInstance, setFormInstance] = useState(0);

  const fileQuery = useQuery({ queryKey: ['file', fileId], queryFn: () => getFile(fileId) });
  const planQuery = useQuery({ queryKey: ['plan', fileId], queryFn: () => getActivePlan(fileId) });
  const today = useServerToday();
  const rows = useMemo(() => (planQuery.data ? buildRows(planQuery.data, today) : []), [planQuery.data, today]);

  if (fileQuery.isPending || planQuery.isPending) return <p className="text-sm text-slate-500">Yükleniyor…</p>;
  if (fileQuery.isError) {
    return (
      <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
        {describeApiError(fileQuery.error, COLLECTION_ERROR_MESSAGES, 'Dosya yüklenemedi.')}
      </p>
    );
  }
  const file = fileQuery.data;
  const header = (
    <div>
      <Link href={`/files/${fileId}`} className="text-sm text-slate-500 hover:text-slate-900">
        ← {file.fileNo}
      </Link>
      <h1 className="mt-1 text-xl font-semibold text-slate-900">
        Tahsilat Al — {file.fileNo} · {file.customerName}
      </h1>
    </div>
  );

  // The receipt outranks every state check below: a posting that pays the
  // file off makes it COMPLETED — the refetch after success must not
  // replace the receipt with "not active".
  if (receipt) {
    return (
      <div className="mx-auto flex max-w-3xl flex-col gap-4">
        {header}
        <CollectionReceipt
          collection={receipt.collection}
          rowsAtSubmit={receipt.rows}
          disposition={receipt.disposition}
          fileId={fileId}
          onAnother={() => {
            setReceipt(null);
            setFormInstance((n) => n + 1); // a fresh, empty form
          }}
        />
      </div>
    );
  }

  const noPlan = planQuery.isError && isAxiosError(planQuery.error) && planQuery.error.response?.status === 404;
  if (planQuery.isError && !noPlan) {
    return (
      <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
        {describeApiError(planQuery.error, COLLECTION_ERROR_MESSAGES, 'Taksit planı yüklenemedi.')}
      </p>
    );
  }
  if (file.status !== 'ACTIVE' || noPlan) {
    return (
      <div className="mx-auto flex max-w-3xl flex-col gap-4">
        {header}
        <p className="rounded-md border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-600">
          {file.status !== 'ACTIVE' ? COLLECTION_ERROR_MESSAGES['FILE_NOT_ACTIVE'] : COLLECTION_ERROR_MESSAGES['NO_ACTIVE_PLAN']}
        </p>
      </div>
    );
  }

  const money = (v: bigint): string => formatMinorUnits(v.toString(), file.currency);
  const openRows = rows.filter((r) => r.remaining > 0n);
  const totalRemaining = openRows.reduce((s, r) => s + r.remaining, 0n);
  const overdueRemaining = openRows.filter((r) => r.overdue).reduce((s, r) => s + r.remaining, 0n);

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6">
      {header}

      <dl className="grid grid-cols-2 gap-4 rounded-lg border border-slate-200 bg-white p-4 text-sm shadow-sm sm:grid-cols-3">
        <div>
          <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">Kalan borç</dt>
          <dd className="mt-1 font-semibold text-slate-900">{money(totalRemaining)}</dd>
        </div>
        <div>
          <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">Gecikmiş</dt>
          <dd className={`mt-1 font-semibold ${overdueRemaining > 0n ? 'text-red-700' : 'text-slate-900'}`}>{money(overdueRemaining)}</dd>
        </div>
        <div>
          <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">Açık taksit</dt>
          <dd className="mt-1 font-semibold text-slate-900">
            {openRows.length} / {rows.length}
          </dd>
        </div>
      </dl>

      <div className="rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
        <CollectionForm
          key={formInstance}
          file={file}
          rows={rows}
          today={today}
          onRefreshRows={() => void planQuery.refetch()}
          submit={async (request, rowsAtSubmit) => {
            const collection =
              request.remainderDisposition?.kind === 'OFFSET'
                ? await confirm({
                    title: 'Fazlayı başka dosyaya aktar',
                    summary: `Tahsilatın fazlası müşterinin başka bir dosyasına avans olarak uygulanacak (${money(BigInt(request.amount))} tahsilat).`,
                    requirePassword: true,
                    run: (confirmPassword) => postCollection(fileId, request, idempotencyKey, confirmPassword),
                  })
                : await postCollection(fileId, request, idempotencyKey);
            renew();
            setReceipt({ collection, rows: rowsAtSubmit, disposition: request.remainderDisposition?.kind ?? null });
            void invalidateAfterCollectionChange(queryClient, fileId);
          }}
          submitLabel={(amount) => (amount && amount > 0n ? `${money(amount)} Tahsil Et` : 'Tahsilatı Kaydet')}
          cancel={
            <Link href={`/files/${fileId}`} className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">
              Vazgeç
            </Link>
          }
        />
      </div>
      {confirmationDialog}
    </div>
  );
}
