'use client';

import { CHANGE_REQUEST_KIND_LABELS, type ChangeRequestDto } from '@alacak-takip/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';

import { CHANGE_REQUEST_ERROR_MESSAGES, CHANGE_REQUESTS_COUNT_KEY, cancelChangeRequest } from '@/lib/change-request-api';
import { describeApiError } from '@/lib/errors';
import { useIdempotencyKey } from '@/lib/idempotency';
import { formatMinorUnits } from '@/lib/money-format';

const DATE_TIME = new Intl.DateTimeFormat('tr-TR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Istanbul' });

// The file's PENDING change request: what was asked, by whom, why. The
// requester can withdraw it ("Talebi geri çek"); an approver opens it.
export function PendingRequestBanner({ request, currency }: { request: ChangeRequestDto; currency: string }) {
  const queryClient = useQueryClient();
  const { key, renew } = useIdempotencyKey();
  const withdraw = useMutation({
    mutationFn: () => cancelChangeRequest(request.id, key),
    onSuccess: () => {
      renew();
      void queryClient.invalidateQueries({ queryKey: ['file-change-requests', request.fileId] });
      void queryClient.invalidateQueries({ queryKey: CHANGE_REQUESTS_COUNT_KEY });
    },
  });
  const amount = BigInt(request.snapshot.difference);
  return (
    <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="font-semibold">Onay bekleyen talep: {CHANGE_REQUEST_KIND_LABELS[request.kind]}</p>
          <p className="mt-1">
            {request.requestedBy.fullName ?? 'Bir kullanıcı'} · {DATE_TIME.format(new Date(request.requestedAt))}
            {amount > 0n && <> · Tutar: {formatMinorUnits(amount, currency)}</>}
          </p>
          <p className="mt-1 text-amber-900">Gerekçe: {request.reason}</p>
        </div>
        <div className="flex gap-2">
          {request.canDecide && (
            <Link href={`/restructurings/${request.id}`} className="rounded-md bg-slate-900 px-3 py-1.5 font-medium text-white hover:bg-slate-800">
              İncele / Karar Ver
            </Link>
          )}
          {request.canCancel && (
            <button
              type="button"
              disabled={withdraw.isPending}
              onClick={() => withdraw.mutate()}
              className="rounded-md border border-amber-400 bg-white px-3 py-1.5 font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-60"
            >
              {withdraw.isPending ? 'Geri çekiliyor…' : 'Talebi geri çek'}
            </button>
          )}
        </div>
      </div>
      {withdraw.isError && (
        <p role="alert" className="mt-2 text-red-700">
          {describeApiError(withdraw.error, CHANGE_REQUEST_ERROR_MESSAGES)}
        </p>
      )}
    </div>
  );
}
