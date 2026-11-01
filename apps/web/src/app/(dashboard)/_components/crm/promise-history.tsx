'use client';

import { useQuery } from '@tanstack/react-query';

import { CHANNEL_LABELS } from '@/lib/crm-labels';
import { getApiErrorMessage } from '@/lib/errors';
import { formatMinorUnits } from '@/lib/money-format';
import { getPromiseHistory } from '@/lib/promise-api';

const FIELD_LABELS: Readonly<Record<string, string>> = {
  promisedAt: 'Söz Tarihi',
  amount: 'Söz Verilen Tutar',
  interviewAt: 'Görüşme Tarihi',
  channel: 'Görüşme Kanalı',
  ownerId: 'Sorumlu Personel',
  note: 'Açıklama',
  status: 'Durum',
};
const DATE_TIME = new Intl.DateTimeFormat('tr-TR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Istanbul' });

const show = (field: string, value: string | null, currency: string, staffName: (id: string) => string): string => {
  if (value === null || value === '') return '—';
  if (field === 'amount') return formatMinorUnits(value, currency);
  if (field === 'promisedAt' || field === 'interviewAt') return `${value.slice(8, 10)}.${value.slice(5, 7)}.${value.slice(0, 4)}`;
  if (field === 'channel') return CHANNEL_LABELS[value as keyof typeof CHANNEL_LABELS] ?? value;
  if (field === 'ownerId') return staffName(value);
  if (field === 'status') return value === 'CANCELLED' ? 'İptal' : value === 'PENDING' ? 'Bekliyor' : value;
  return value;
};

// "Kim, ne zaman, ne değişti (eski → yeni), neden" (§36) for one promise.
export function PromiseHistory({ promiseId, currency, staffName }: { promiseId: string; currency: string; staffName: (id: string) => string }) {
  const query = useQuery({ queryKey: ['promise-history', promiseId], queryFn: () => getPromiseHistory(promiseId) });
  if (query.isPending) return <p className="text-xs text-slate-500">Yükleniyor…</p>;
  if (query.isError) return <p className="text-xs text-red-600">{getApiErrorMessage(query.error, 'Geçmiş yüklenemedi.')}</p>;
  if (query.data.length === 0) return <p className="text-xs text-slate-500">Değişiklik yok.</p>;
  return (
    <ol className="flex flex-col gap-2">
      {query.data.map((h, i) => (
        <li key={`${h.occurredAt}-${i}`} className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-700">
          <p className="font-medium text-slate-900">
            {h.action === 'promise.cancel' ? 'İptal edildi' : 'Düzenlendi'} · {h.user.fullName ?? 'Silinmiş kullanıcı'} · {DATE_TIME.format(new Date(h.occurredAt))}
          </p>
          <ul className="mt-1">
            {h.changes.map((c) => (
              <li key={c.field}>
                {FIELD_LABELS[c.field] ?? c.field}: {show(c.field, c.old, currency, staffName)} → <strong>{show(c.field, c.new, currency, staffName)}</strong>
              </li>
            ))}
          </ul>
          {h.reason && <p className="mt-1 text-slate-500">Neden: {h.reason}</p>}
        </li>
      ))}
    </ol>
  );
}
