'use client';

import { useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';

import { ReasonAction } from '../reason-action';
import { CalendarIcon, CHANNEL_ICON, FileIcon, InfoIcon } from './icons';
import { PromiseEditDialog } from './promise-edit-dialog';
import { PromiseHistory } from './promise-history';
import { daysUntil } from './time';
import { Badge, InfoAlert, Tooltip } from './ui';

import {
  CHANNEL_LABELS,
  CRM_ERROR_MESSAGES,
  PROMISE_AUTO_STATUS_TEXT,
  PROMISE_AUTO_STATUS_TITLE,
  PROMISE_STATUS_LABELS,
  PROMISE_STATUS_TONE,
} from '@/lib/crm-labels';
import { useStaffOptions } from '@/lib/lookup-api';
import { formatMinorUnits } from '@/lib/money-format';
import { canAddInteraction } from '@/lib/permissions';
import { cancelPromise } from '@/lib/promise-api';
import type { PaymentPromise } from '@/lib/promise-types';
import { useAuthStore } from '@/store/auth.store';

const BAR: Record<PaymentPromise['status'], string> = {
  PENDING: 'bg-violet-400',
  KEPT: 'bg-emerald-500',
  PARTIALLY_KEPT: 'bg-amber-500',
  BROKEN: 'bg-red-500',
  CANCELLED: 'bg-gray-300',
};

const whenLabel = (p: PaymentPromise): { text: string; tone: string } => {
  const days = daysUntil(p.promisedAt);
  if (p.status !== 'PENDING') return { text: '', tone: '' };
  if (days > 1) return { text: `${days} gün kaldı`, tone: 'text-slate-500' };
  if (days === 1) return { text: 'yarın', tone: 'text-amber-600' };
  if (days === 0) return { text: 'bugün — gün bitince değerlendirilir', tone: 'text-amber-600' };
  return { text: 'süresi doldu — ilk gece çalışmasında değerlendirilir', tone: 'text-slate-500' };
};

function PromiseStatusBadge({ promise }: { promise: PaymentPromise }) {
  const tip =
    promise.status === 'PENDING'
      ? 'Bu durum elle değiştirilemez. Müşterinin ödemek için söz gününün tamamı vardır: sistem ertesi gece gerçek tahsilatlara bakarak Tutuldu / Kısmen Tutuldu / Bozuldu olarak günceller (tutarın tamamı gelirse hemen Tutuldu olur).'
      : promise.status === 'CANCELLED'
        ? 'Bu söz iptal edildi; değerlendirilmez.'
        : `Sistem tarafından ${promise.evaluatedAt ? new Date(promise.evaluatedAt).toLocaleDateString('tr-TR') : ''} tarihinde gerçek tahsilat kayıtlarına göre belirlendi; elle değiştirilemez.`;
  return (
    <Tooltip id={`promise-tip-${promise.id}`} label={tip}>
      <span className="inline-flex items-center gap-1">
        <Badge tone={PROMISE_STATUS_TONE[promise.status]} dot>
          {PROMISE_STATUS_LABELS[promise.status]}
        </Badge>
        <InfoIcon className="h-3.5 w-3.5 text-slate-400" />
      </span>
    </Tooltip>
  );
}

function PromiseCard({ promise, showCustomer }: { promise: PaymentPromise; showCustomer: boolean }) {
  const queryClient = useQueryClient();
  const ChannelIcon = CHANNEL_ICON[promise.channel];
  const evaluated = promise.status === 'KEPT' || promise.status === 'PARTIALLY_KEPT' || promise.status === 'BROKEN';
  const pct = evaluated ? Math.min(100, Number((BigInt(promise.keptAmount) * 100n) / (BigInt(promise.amount) || 1n))) : 0;
  const when = whenLabel(promise);
  const [editing, setEditing] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const staff = useStaffOptions(historyOpen);
  const staffName = (id: string): string => staff.data?.find((s) => s.id === id)?.fullName ?? 'Bilinmeyen personel';
  // §23: editable while the system has not judged it — PENDING, its day
  // not passed (the API enforces the same).
  // Taking, editing and cancelling a promise: ADD_INTERACTION (not Muhasebe).
  const mayChange = canAddInteraction(useAuthStore((s) => s.user?.role));
  const editable = mayChange && promise.status === 'PENDING' && daysUntil(promise.promisedAt) >= 0;

  return (
    <li className={`rounded-xl border border-slate-200 bg-white p-4 shadow-sm transition hover:shadow-md ${promise.status === 'CANCELLED' ? 'opacity-70' : ''}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className={`text-xl font-semibold tabular-nums tracking-tight ${promise.status === 'CANCELLED' ? 'text-slate-400 line-through' : 'text-slate-900'}`}>
            {formatMinorUnits(promise.amount, promise.currency)}
          </p>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-sm text-slate-600">
            <CalendarIcon className="h-4 w-4 text-slate-400" />
            {new Date(promise.promisedAt).toLocaleDateString('tr-TR', { day: 'numeric', month: 'long', year: 'numeric' })}
            {when.text && <span className={`text-xs font-medium ${when.tone}`}>· {when.text}</span>}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <PromiseStatusBadge promise={promise} />
          {promise.edited && (
            <button type="button" onClick={() => setHistoryOpen((o) => !o)} aria-expanded={historyOpen} title="Kim, ne zaman, ne değişti, neden">
              <Badge tone="blue">Düzenlendi</Badge>
            </button>
          )}
          {editable && (
            <button
              type="button"
              onClick={() => setEditing(true)}
              className="rounded-md px-2 py-1 text-xs font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-900"
            >
              Düzenle
            </button>
          )}
          {mayChange && promise.status === 'PENDING' && (
            <ReasonAction
              label="İptal Et"
              title="Ödeme sözünü iptal et"
              description="Söz değerlendirmeye alınmaz. Müşteri sözünü geri aldıysa veya yanlış kaydedildiyse kullanın; tahsil edilmeyen bir söz için “Bozuldu” sonucunu sistem kendisi verir."
              confirmLabel="Sözü İptal Et"
              tone="danger"
              run={(reason, key) => cancelPromise(promise.id, reason, key)}
              onSuccess={() => void queryClient.invalidateQueries({ queryKey: ['promises'] })}
              errorMessages={CRM_ERROR_MESSAGES}
              triggerClassName="rounded-md px-2 py-1 text-xs font-medium text-slate-500 hover:bg-red-50 hover:text-red-700"
            />
          )}
        </div>
      </div>

      {evaluated && (
        <div className="mt-3">
          <div className="flex justify-between text-xs text-slate-500">
            <span>Tahsil edilen</span>
            <span className="font-medium tabular-nums text-slate-700">
              {formatMinorUnits(promise.keptAmount, promise.currency)} / {formatMinorUnits(promise.amount, promise.currency)}
            </span>
          </div>
          <div className="mt-1 h-2 overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
            <div className={`h-full rounded-full ${BAR[promise.status]}`} style={{ width: `${Math.max(pct, 2)}%` }} />
          </div>
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500">
        <span className="inline-flex items-center gap-1">
          <ChannelIcon className="h-3.5 w-3.5" /> {CHANNEL_LABELS[promise.channel]}
        </span>
        <span>Görüşme: {new Date(promise.interviewAt).toLocaleDateString('tr-TR')}</span>
        {promise.fileId && (
          <Link href={`/files/${promise.fileId}`} className="inline-flex items-center gap-1 hover:text-slate-900">
            <FileIcon className="h-3.5 w-3.5" /> Dosya
          </Link>
        )}
        {showCustomer && (
          <Link href={`/customers/${promise.customerId}?tab=promises`} className="hover:text-slate-900">
            Müşteri →
          </Link>
        )}
      </div>
      {promise.note && <p className="mt-2 rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-700">{promise.note}</p>}
      {historyOpen && (
        <div className="mt-3 border-t border-slate-100 pt-3">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Değişiklik geçmişi</p>
          <PromiseHistory promiseId={promise.id} currency={promise.currency} staffName={staffName} />
        </div>
      )}
      {editing && <PromiseEditDialog promise={promise} onClose={() => setEditing(false)} />}
    </li>
  );
}

export function PromiseAutoStatusAlert() {
  return <InfoAlert title={PROMISE_AUTO_STATUS_TITLE}>{PROMISE_AUTO_STATUS_TEXT}</InfoAlert>;
}

export function PromiseList({ promises, showCustomer = false }: { promises: PaymentPromise[]; showCustomer?: boolean }) {
  return (
    <ul className="grid gap-3 lg:grid-cols-2">
      {promises.map((p) => (
        <PromiseCard key={p.id} promise={p} showCustomer={showCustomer} />
      ))}
    </ul>
  );
}
