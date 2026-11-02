'use client';

import { openLines, shiftDueDates } from '@alacak-takip/domain';
import { CHANGE_REQUEST_KIND_LABELS, CHANGE_REQUEST_REASON_MIN, NO_APPROVER_AVAILABLE_MESSAGE, type ChangeRequestKind, type ChangeRequestPreviewDto, type ReductionDistribution } from '@alacak-takip/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';

import { ChangePreview } from '../../../../_components/change-request/change-preview';
import { LegalFollowUpBanner } from '../../../../_components/change-request/legal-banner';
import { isConfirmationCancelled, useConfirmationStep } from '../../../../_components/confirm-action-dialog';
import { DialogShell } from '../../../../_components/dialog-shell';
import { useServerToday } from '../collection-form/allocation-model';

import {
  CHANGE_REQUEST_ERROR_MESSAGES,
  CHANGE_REQUESTS_COUNT_KEY,
  createChangeRequest,
  getChangeRequestApprovers,
  previewChangeRequest,
  type ChangeRequestBody,
} from '@/lib/change-request-api';
import { blockedForNoApprover, changeActionLabel, noApproverFor } from '@/lib/change-request-rules';
import { invalidateAfterCollectionChange } from '@/lib/collection-api';
import { describeApiError, getApiErrorCode } from '@/lib/errors';
import type { ReceivableFileItem } from '@/lib/file-types';
import { useIdempotencyKey } from '@/lib/idempotency';
import { dateInputToLocalDate, formatLocalDate, localDateToDateInput } from '@/lib/local-date';
import { formatMinorUnits } from '@/lib/money-format';
import { parseMajorAmountToMinorUnits } from '@/lib/money-input';
import { canApproveChange } from '@/lib/permissions';
import type { Plan } from '@/lib/plan-types';
import { useAuthStore } from '@/store/auth.store';

type Props = { kind: ChangeRequestKind; file: ReceivableFileItem; plan: Plan; onClose: () => void; onDone: (message: string) => void };

const LEGAL_FOLLOW_UP = new Set(['TRANSFERRED', 'IN_PROCEEDINGS']);

// Vade Değişikliği / Borç Azaltma / Borç Silme Talebi (spec §25 pattern):
// form → Önizle (the server computes exactly what will be saved, §9) →
// Gönder (password confirmation; a write-off is a red danger dialog and the
// file number must be typed). Nothing changes the plan here: the request
// goes to an approver, or is applied at once when the preview says
// "Doğrudan uygulanacak".
export function ChangeRequestDialog({ kind, file, plan, onClose, onDone }: Props) {
  const queryClient = useQueryClient();
  const today = useServerToday();
  const { key, renew } = useIdempotencyKey();
  const { confirm, dialog: confirmationDialog } = useConfirmationStep();
  const user = useAuthStore((s) => s.user);
  const title = changeActionLabel(kind, canApproveChange(user, kind));

  // §34: a request nobody could approve would wait forever. When the user
  // does not approve this kind themselves and no other active user could
  // (role + grant + scope), warn and block Gönder — unless the preview says
  // it applies at once without approval (a vade move within the free days).
  // The API refuses it the same way (409 NO_APPROVER_AVAILABLE).
  const approvers = useQuery({ queryKey: ['change-request-approvers', file.id], queryFn: () => getChangeRequestApprovers(file.id) });
  const noApprover = noApproverFor(approvers.data, kind);

  const open = useMemo(
    () =>
      openLines(
        plan.installments.map((i) => ({
          id: i.id,
          seq: i.seq,
          dueDate: dateInputToLocalDate(i.dueDate.slice(0, 10)),
          amount: BigInt(i.amount),
          paidAmount: BigInt(i.paidAmount),
          cancelled: i.status === 'CANCELLED',
        })),
      ),
    [plan],
  );
  const openBalance = open.reduce((s, l) => s + l.amount, 0n);

  const [dates, setDates] = useState<Record<string, string>>({}); // installmentId → YYYY-MM-DD
  const [shiftAmount, setShiftAmount] = useState('1');
  const [shiftUnit, setShiftUnit] = useState<'DAYS' | 'MONTHS'>('MONTHS');
  const [amountText, setAmountText] = useState('');
  const [distribution, setDistribution] = useState<ReductionDistribution>('BACKWARD');
  const [typedFileNo, setTypedFileNo] = useState('');
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const [preview, setPreview] = useState<ChangeRequestPreviewDto | null>(null);

  const reset = () => setPreview(null);
  const amount = parseMajorAmountToMinorUnits(amountText);

  const body = useMemo((): ChangeRequestBody | null => {
    const trimmed = reason.trim();
    if (kind === 'DUE_DATE_CHANGE') {
      const changes = Object.entries(dates)
        .filter(([, v]) => v !== '')
        .map(([installmentId, v]) => ({ installmentId, newDueDate: dateInputToLocalDate(v) }));
      return changes.length > 0 ? { kind, basePlanId: plan.id, payload: { changes }, reason: trimmed } : null;
    }
    if (kind === 'DEBT_REDUCTION') {
      return amount !== null && amount > 0n ? { kind, basePlanId: plan.id, payload: { amountKurus: amount.toString(), distribution }, reason: trimmed } : null;
    }
    return { kind, basePlanId: plan.id, payload: {}, reason: trimmed, confirmFileNo: typedFileNo.trim() };
  }, [kind, dates, amount, distribution, reason, typedFileNo, plan.id]);

  const reasonOk = reason.trim().length >= CHANGE_REQUEST_REASON_MIN;
  const fileNoOk = kind !== 'DEBT_WRITE_OFF' || typedFileNo.trim() === file.fileNo;
  const reasonError = touched && !reasonOk ? `Gerekçe en az ${CHANGE_REQUEST_REASON_MIN} karakter olmalıdır.` : null;

  const previewMutation = useMutation({
    mutationFn: () => {
      if (!body) throw new Error('nothing to preview');
      return previewChangeRequest(file.id, body);
    },
    onSuccess: setPreview,
    onError: (error) => {
      if (getApiErrorCode(error) === 'PLAN_CHANGED') void invalidateAfterCollectionChange(queryClient, file.id);
    },
  });

  const submit = useMutation({
    mutationFn: () => {
      if (!body || !preview) throw new Error('preview first');
      const label = CHANGE_REQUEST_KIND_LABELS[kind];
      const direct = preview.approval !== 'NEEDS_APPROVAL';
      return confirm({
        title: kind === 'DEBT_WRITE_OFF' ? `${file.fileNo} — borcun tamamı silinecek` : `${label} talebini gönder`,
        summary:
          kind === 'DEBT_WRITE_OFF'
            ? `Kalan borç (${formatMinorUnits(preview.difference, file.currency)}) silinecek ve dosya "Silindi" durumuna geçecek. Bu işlem geri alınamaz.`
            : direct
              ? `${label} hemen uygulanacak; eski plan korunur, yeni bir plan sürümü oluşturulur.`
              : `${label} talebi onaya gönderilecek. Onaylanana kadar plan değişmez.`,
        tone: kind === 'DEBT_WRITE_OFF' ? 'danger' : 'default',
        confirmLabel: direct ? 'Uygula' : 'Onaya Gönder',
        requirePassword: true,
        run: (confirmPassword) => createChangeRequest(file.id, body, key, confirmPassword),
      });
    },
    onSuccess: (result) => {
      renew();
      void invalidateAfterCollectionChange(queryClient, file.id);
      void queryClient.invalidateQueries({ queryKey: ['file-history', file.id] });
      void queryClient.invalidateQueries({ queryKey: ['file-change-requests', file.id] });
      void queryClient.invalidateQueries({ queryKey: CHANGE_REQUESTS_COUNT_KEY });
      onDone(result.request.status === 'APPROVED' ? `${CHANGE_REQUEST_KIND_LABELS[kind]} uygulandı.` : `${CHANGE_REQUEST_KIND_LABELS[kind]} talebi onaya gönderildi.`);
    },
    onError: (error) => {
      if (getApiErrorCode(error) === 'PLAN_CHANGED') {
        setPreview(null);
        void invalidateAfterCollectionChange(queryClient, file.id);
      }
    },
  });

  const money = (v: bigint | string): string => formatMinorUnits(v.toString(), file.currency);
  const previewError = previewMutation.isError ? describeApiError(previewMutation.error, CHANGE_REQUEST_ERROR_MESSAGES) : null;
  const submitError = submit.isError && !isConfirmationCancelled(submit.error) ? describeApiError(submit.error, CHANGE_REQUEST_ERROR_MESSAGES) : null;
  const canPreview = body !== null && !previewMutation.isPending;
  const blockedForApprover = blockedForNoApprover(noApprover, preview);
  const canSubmit = preview !== null && preview.totalsMatch && reasonOk && fileNoOk && !blockedForApprover && !submit.isPending;

  return (
    <DialogShell title={title} subtitle={`${file.fileNo} · ${file.customerName}`} wide>
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          setTouched(true);
          if (canSubmit) submit.mutate();
        }}
        className="flex flex-col gap-4"
      >
        {LEGAL_FOLLOW_UP.has(file.legalStatus) && <LegalFollowUpBanner />}
        {noApprover && (
          <p role="alert" className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            {NO_APPROVER_AVAILABLE_MESSAGE}
          </p>
        )}

        {kind === 'DUE_DATE_CHANGE' && (
          <>
            <div className="flex flex-wrap items-end gap-2 rounded-md bg-slate-50 p-3 text-sm">
              <span className="pb-2 text-slate-700">Kalan tüm taksitleri</span>
              <input
                type="number"
                min={1}
                max={shiftUnit === 'MONTHS' ? 36 : 730}
                value={shiftAmount}
                onChange={(e) => setShiftAmount(e.target.value)}
                aria-label="Erteleme miktarı"
                className="w-20 rounded-md border border-slate-300 px-2 py-1.5"
              />
              <select value={shiftUnit} onChange={(e) => setShiftUnit(e.target.value as 'DAYS' | 'MONTHS')} aria-label="Erteleme birimi" className="rounded-md border border-slate-300 px-2 py-1.5">
                <option value="MONTHS">ay</option>
                <option value="DAYS">gün</option>
              </select>
              <button
                type="button"
                onClick={() => {
                  const n = Number(shiftAmount);
                  if (!Number.isInteger(n) || n < 1) return;
                  const filled: Record<string, string> = {};
                  for (const c of shiftDueDates(open, shiftUnit, n)) filled[c.sourceInstallmentId] = localDateToDateInput(c.dueDate);
                  setDates(filled);
                  reset();
                }}
                className="rounded-md border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-100"
              >
                ertele
              </button>
            </div>
            <div className="overflow-x-auto rounded-md border border-slate-200">
              <table className="min-w-full divide-y divide-slate-200 text-sm">
                <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-3 py-2">Taksit</th>
                    <th className="px-3 py-2 text-right">Kalan</th>
                    <th className="px-3 py-2">Mevcut vade</th>
                    <th className="px-3 py-2">Yeni vade</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {open.map((line) => (
                    <tr key={line.sourceInstallmentId}>
                      <td className="px-3 py-2 font-medium text-slate-900">{line.seq}. taksit</td>
                      <td className="px-3 py-2 text-right">{money(line.amount)}</td>
                      <td className="px-3 py-2 text-slate-600">{formatLocalDate(line.dueDate)}</td>
                      <td className="px-3 py-2">
                        <input
                          type="date"
                          aria-label={`${line.seq}. taksit yeni vade`}
                          min={localDateToDateInput(today)}
                          value={dates[line.sourceInstallmentId] ?? ''}
                          onChange={(e) => {
                            setDates((d) => ({ ...d, [line.sourceInstallmentId]: e.target.value }));
                            reset();
                          }}
                          className="rounded-md border border-slate-300 px-2 py-1"
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-xs text-slate-500">
              Tutarlar değişmez. Yalnızca açık (ödenmemiş) taksitler taşınır; ödenen kısımlar eski plan sürümünde kalır. Devreden bakiyeler taşındıkları vadeyle görünür.
            </p>
          </>
        )}

        {kind === 'DEBT_REDUCTION' && (
          <div className="flex flex-col gap-3 text-sm">
            <p className="text-slate-700">
              Kalan borç: <strong>{money(openBalance)}</strong>
            </p>
            <label className="flex flex-col gap-1">
              <span className="text-slate-700">Azaltılacak tutar (₺)</span>
              <input
                inputMode="decimal"
                value={amountText}
                onChange={(e) => {
                  setAmountText(e.target.value);
                  reset();
                }}
                placeholder="ör. 1.500,00"
                aria-invalid={amountText !== '' && (amount === null || amount <= 0n || amount > openBalance)}
                className="w-48 rounded-md border border-slate-300 px-3 py-2"
              />
              {amountText !== '' && amount === null && <span className="text-xs text-red-600">Geçerli bir tutar girin (ör. 1500,50).</span>}
              {amount !== null && amount > openBalance && <span className="text-xs text-red-600">Tutar kalan borçtan büyük olamaz.</span>}
            </label>
            <fieldset className="flex flex-col gap-1">
              <legend className="text-slate-700">Dağıtım</legend>
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  checked={distribution === 'BACKWARD'}
                  onChange={() => {
                    setDistribution('BACKWARD');
                    reset();
                  }}
                />
                Son taksitten geriye doğru (önerilen)
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  checked={distribution === 'PROPORTIONAL'}
                  onChange={() => {
                    setDistribution('PROPORTIONAL');
                    reset();
                  }}
                />
                Tüm taksitlere orantılı
              </label>
            </fieldset>
          </div>
        )}

        {kind === 'DEBT_WRITE_OFF' && (
          <div className="flex flex-col gap-3 text-sm">
            <p className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-red-800">
              Dosyanın kalan borcunun <strong>tamamı</strong> ({money(openBalance)}) silinecek. Onay anında açık olan tutar silinir; dosya “Silindi” durumuna geçer ve bu işlem
              geri alınamaz.
            </p>
            <label className="flex flex-col gap-1">
              <span className="text-slate-700">
                Onaylamak için dosya numarasını yazın: <code className="font-semibold">{file.fileNo}</code>
              </span>
              <input
                value={typedFileNo}
                onChange={(e) => setTypedFileNo(e.target.value)}
                autoComplete="off"
                aria-invalid={touched && !fileNoOk}
                className="w-56 rounded-md border border-slate-300 px-3 py-2"
              />
              {touched && !fileNoOk && <span className="text-xs text-red-600">Dosya numarası eşleşmiyor.</span>}
            </label>
          </div>
        )}

        <label className="flex flex-col gap-1 text-sm">
          <span className="text-slate-700">Gerekçe (talep, onay ve denetim kaydına yazılır)</span>
          <textarea
            rows={2}
            maxLength={1000}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            onBlur={() => setTouched(true)}
            aria-invalid={reasonError !== null}
            className="rounded-md border border-slate-300 px-3 py-2"
          />
          {reasonError && <span className="text-xs text-red-600">{reasonError}</span>}
        </label>

        <div>
          <button
            type="button"
            disabled={!canPreview}
            onClick={() => previewMutation.mutate()}
            className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {previewMutation.isPending ? 'Hesaplanıyor…' : 'Önizle'}
          </button>
        </div>
        {previewError && <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">{previewError}</p>}
        {preview && <ChangePreview snapshot={preview} currency={file.currency} />}

        {submitError && (
          <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
            {submitError}
          </p>
        )}

        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">
            Vazgeç
          </button>
          <button
            type="submit"
            disabled={!canSubmit}
            title={preview === null ? 'Önce önizleyin' : undefined}
            className={`rounded-md px-4 py-2 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-50 ${
              kind === 'DEBT_WRITE_OFF' ? 'bg-red-600 hover:bg-red-700' : 'bg-slate-900 hover:bg-slate-800'
            }`}
          >
            {submit.isPending ? 'İşleniyor…' : 'Gönder'}
          </button>
        </div>
      </form>
      {confirmationDialog}
    </DialogShell>
  );
}
