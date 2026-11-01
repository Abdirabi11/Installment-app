'use client';

import { CHANGE_REQUEST_KIND_LABELS, CHANGE_REQUEST_REJECT_NOTE_MIN, CHANGE_REQUEST_STATUS_LABELS } from '@alacak-takip/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';

import { BackButton } from '../../_components/back-button';
import { ChangePreview } from '../../_components/change-request/change-preview';
import { LegalFollowUpBanner } from '../../_components/change-request/legal-banner';
import { isConfirmationCancelled, useConfirmationStep } from '../../_components/confirm-action-dialog';
import { approveChangeRequest, CHANGE_REQUEST_ERROR_MESSAGES, CHANGE_REQUESTS_COUNT_KEY, getChangeRequest, rejectChangeRequest } from '@/lib/change-request-api';
import { describeApiError, getApiErrorMessage } from '@/lib/errors';
import { useIdempotencyKey } from '@/lib/idempotency';
import { formatMinorUnits } from '@/lib/money-format';

const DATE_TIME = new Intl.DateTimeFormat('tr-TR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Istanbul' });

// One change request: what the requester saw (snapshot) next to what
// approving it would do NOW (a collection may have been posted since), the
// legal-follow-up warning, and the decision — Onayla (password; a write-off
// retypes the file number) or Reddet (a note, no password).
export default function ApprovalDetailPage() {
  const { id } = useParams<{ id: string }>();
  const queryClient = useQueryClient();
  const approveKey = useIdempotencyKey();
  const rejectKey = useIdempotencyKey();
  const { confirm, dialog } = useConfirmationStep();
  const [note, setNote] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const [typedFileNo, setTypedFileNo] = useState('');

  const query = useQuery({ queryKey: ['change-request', id], queryFn: () => getChangeRequest(id) });
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['change-request', id] });
    void queryClient.invalidateQueries({ queryKey: ['change-requests'] });
    void queryClient.invalidateQueries({ queryKey: CHANGE_REQUESTS_COUNT_KEY });
  };

  const approve = useMutation({
    mutationFn: () => {
      const r = query.data;
      if (!r) throw new Error('not loaded');
      const writeOff = r.kind === 'DEBT_WRITE_OFF';
      return confirm({
        title: `${CHANGE_REQUEST_KIND_LABELS[r.kind]} talebini onayla`,
        summary: writeOff
          ? `${r.fileNo}: kalan borcun tamamı silinecek ve dosya “Silindi” durumuna geçecek. Bu işlem geri alınamaz.`
          : `${r.fileNo}: değişiklik uygulanacak; eski plan korunur, yeni bir plan sürümü oluşturulur.`,
        tone: writeOff ? 'danger' : 'default',
        confirmLabel: 'Onayla',
        requirePassword: true,
        run: (confirmPassword) =>
          approveChangeRequest(id, { ...(writeOff ? { confirmFileNo: typedFileNo.trim() } : {}), ...(note.trim() ? { decisionNote: note.trim() } : {}) }, approveKey.key, confirmPassword),
      });
    },
    onSuccess: () => {
      approveKey.renew();
      refresh();
    },
    onError: (error) => {
      if (!isConfirmationCancelled(error)) refresh();
    },
  });

  const reject = useMutation({
    mutationFn: () => rejectChangeRequest(id, note.trim(), rejectKey.key),
    onSuccess: () => {
      rejectKey.renew();
      setRejecting(false);
      refresh();
    },
  });

  if (query.isPending) return <p className="text-sm text-slate-500">Yükleniyor…</p>;
  if (query.isError) {
    return (
      <div className="flex flex-col gap-4">
        <BackButton fallbackHref="/restructurings" />
        <p role="alert" className="text-sm text-red-600">
          {getApiErrorMessage(query.error, 'Talep yüklenemedi.')}
        </p>
      </div>
    );
  }

  const r = query.data;
  const currency = r.snapshot.currency;
  const writeOff = r.kind === 'DEBT_WRITE_OFF';
  const fileNoOk = !writeOff || typedFileNo.trim() === r.fileNo;
  const noteOk = note.trim().length >= CHANGE_REQUEST_REJECT_NOTE_MIN;
  const error =
    (approve.isError && !isConfirmationCancelled(approve.error) ? describeApiError(approve.error, CHANGE_REQUEST_ERROR_MESSAGES) : null) ??
    (reject.isError ? describeApiError(reject.error, CHANGE_REQUEST_ERROR_MESSAGES) : null);

  return (
    <div className="flex flex-col gap-6">
      <BackButton fallbackHref="/restructurings" />
      <div className="rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold text-slate-900">
              {CHANGE_REQUEST_KIND_LABELS[r.kind]} Talebi ·{' '}
              <Link href={`/files/${r.fileId}`} className="underline-offset-2 hover:underline">
                {r.fileNo}
              </Link>
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              {r.branchName} · Talep eden: {r.requestedBy.fullName ?? '—'} · {DATE_TIME.format(new Date(r.requestedAt))}
            </p>
          </div>
          <span className="rounded-full bg-slate-100 px-3 py-1 text-sm font-medium text-slate-800">{CHANGE_REQUEST_STATUS_LABELS[r.status]}</span>
        </div>
        <p className="mt-4 text-sm text-slate-800">
          <span className="font-medium">Gerekçe:</span> {r.reason}
        </p>
        {r.decidedBy && (
          <p className="mt-2 text-sm text-slate-600">
            Karar: {r.decidedBy.fullName ?? '—'} · {r.decidedAt ? DATE_TIME.format(new Date(r.decidedAt)) : ''}
            {r.decisionNote && <> · {r.decisionNote}</>}
          </p>
        )}
      </div>

      {r.snapshot.legalFollowUp && <LegalFollowUpBanner />}

      <div className="grid gap-6 lg:grid-cols-2">
        <section className="flex flex-col gap-2">
          <h2 className="text-base font-semibold text-slate-900">Talep anında (v{r.snapshot.basePlanVersion})</h2>
          <ChangePreview snapshot={r.snapshot} currency={currency} showApproval={false} />
        </section>
        <section className="flex flex-col gap-2">
          <h2 className="text-base font-semibold text-slate-900">Şu an onaylanırsa</h2>
          {r.current.valid ? (
            <>
              {r.current.preview.difference !== r.snapshot.difference && (
                <p className="rounded-md bg-sky-50 px-3 py-2 text-sm text-sky-900">
                  Talepten sonra dosya değişti: talep edilen {formatMinorUnits(r.snapshot.difference, currency)}, şu an uygulanacak{' '}
                  <strong>{formatMinorUnits(r.current.preview.difference, currency)}</strong>.
                </p>
              )}
              <ChangePreview snapshot={r.current.preview} currency={currency} showApproval={false} />
            </>
          ) : (
            <p className="rounded-md bg-slate-100 px-3 py-2 text-sm text-slate-700">
              {r.status === 'PENDING' ? 'Dosya talepten sonra değişti, yeni talep oluşturun. Onaylanırsa talep geçersiz sayılır.' : 'Bu talep artık onay beklemiyor.'}
            </p>
          )}
        </section>
      </div>

      {r.canDecide && (
        <div className="flex flex-col gap-3 rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
          <h2 className="text-base font-semibold text-slate-900">Karar</h2>
          {writeOff && !rejecting && (
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-slate-700">
                Onaylamak için dosya numarasını yazın: <code className="font-semibold">{r.fileNo}</code>
              </span>
              <input value={typedFileNo} onChange={(e) => setTypedFileNo(e.target.value)} autoComplete="off" className="w-56 rounded-md border border-slate-300 px-3 py-2" />
            </label>
          )}
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-slate-700">{rejecting ? `Ret gerekçesi (zorunlu, en az ${CHANGE_REQUEST_REJECT_NOTE_MIN} karakter)` : 'Not (isteğe bağlı)'}</span>
            <textarea rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} className="rounded-md border border-slate-300 px-3 py-2" />
          </label>
          {error && (
            <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
              {error}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            {rejecting ? (
              <>
                <button type="button" onClick={() => setRejecting(false)} className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">
                  Vazgeç
                </button>
                <button
                  type="button"
                  disabled={!noteOk || reject.isPending}
                  onClick={() => reject.mutate()}
                  className="rounded-md bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {reject.isPending ? 'İşleniyor…' : 'Reddet'}
                </button>
              </>
            ) : (
              <>
                <button type="button" onClick={() => setRejecting(true)} className="rounded-md border border-red-300 px-4 py-2 text-sm font-medium text-red-700 hover:bg-red-50">
                  Reddet…
                </button>
                <button
                  type="button"
                  disabled={!fileNoOk || approve.isPending}
                  onClick={() => approve.mutate()}
                  className={`rounded-md px-4 py-2 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-50 ${writeOff ? 'bg-red-600 hover:bg-red-700' : 'bg-slate-900 hover:bg-slate-800'}`}
                >
                  {approve.isPending ? 'İşleniyor…' : 'Onayla'}
                </button>
              </>
            )}
          </div>
        </div>
      )}
      {dialog}
    </div>
  );
}
