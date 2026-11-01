'use client';

import { AGING_CLASS_CODES, AGING_CLASS_LABELS, agingClassRangeLabel, DUE_DATE_CHANGE_FREE_DAYS_MAX, MAX_AGING_DAYS } from '@alacak-takip/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';

import { agingClassEnds, buildAgingClasses } from '@/lib/aging-classes-form';
import { getSystemSettings, updateSystemSettings } from '@/lib/change-request-api';
import { describeApiError, getApiErrorMessage } from '@/lib/errors';
import { useIdempotencyKey } from '@/lib/idempotency';

const DATE_TIME = new Intl.DateTimeFormat('tr-TR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Istanbul' });

// Sistem Ayarları (§34 Sistem Yöneticisi: "Sistem ayarları") — SYSTEM_ADMIN
// only (the API refuses everyone else). Every change states a reason and is
// audited (settings.update) with the old and new value — one audit row per
// setting that actually changed. §20 Gecikme sınıfları: "Süreler sistem
// ayarlarından değiştirilebilmelidir"; they drive automatic tasks, the
// Gecikmiş Alacaklar screen, Hukuki Takip Adayları and Risk Altındaki Alacak.
export default function SystemSettingsPage() {
  const queryClient = useQueryClient();
  const { key, renew } = useIdempotencyKey();
  const query = useQuery({ queryKey: ['system-settings'], queryFn: getSystemSettings });
  const [days, setDays] = useState('');
  const [ends, setEnds] = useState<string[]>([]);
  const [reason, setReason] = useState('');
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (query.data) {
      setDays(String(query.data.dueDateChangeFreeDays));
      setEnds(agingClassEnds(query.data.agingClasses));
    }
  }, [query.data]);

  const n = Number(days);
  const aging = buildAgingClasses(ends);
  const valid = days.trim() !== '' && Number.isInteger(n) && n >= 0 && n <= DUE_DATE_CHANGE_FREE_DAYS_MAX && aging.problems.length === 0 && reason.trim().length >= 3;

  const save = useMutation({
    mutationFn: () => updateSystemSettings({ dueDateChangeFreeDays: n, agingClasses: aging.classes, reason: reason.trim() }, key),
    onSuccess: (data) => {
      renew();
      setReason('');
      setSaved(true);
      queryClient.setQueryData(['system-settings'], data);
    },
  });

  if (query.isPending) return <p className="text-sm text-slate-500">Yükleniyor…</p>;
  if (query.isError) {
    return (
      <p role="alert" className="text-sm text-red-600">
        {getApiErrorMessage(query.error, 'Ayarlar yüklenemedi.')}
      </p>
    );
  }

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <h1 className="text-xl font-semibold text-slate-900">Sistem Ayarları</h1>
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          setSaved(false);
          if (valid) save.mutate();
        }}
        className="flex flex-col gap-4 rounded-lg border border-slate-200 bg-white p-6 shadow-sm"
      >
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-slate-800">Onaysız yapılabilecek en fazla vade erteleme (gün)</span>
          <input
            type="number"
            min={0}
            max={DUE_DATE_CHANGE_FREE_DAYS_MAX}
            value={days}
            onChange={(e) => setDays(e.target.value)}
            className="w-32 rounded-md border border-slate-300 px-3 py-2"
          />
          <span className="text-xs text-slate-500">
            Her değişen taksiti en fazla bu kadar gün erteleyen vade değişikliği onaysız uygulanır. Vadeyi öne çekmek hiçbir zaman onay gerektirmez. 0: her erteleme onaya gider.
          </span>
        </label>
        <fieldset className="flex flex-col gap-2 border-t border-slate-200 pt-4 text-sm">
          <legend className="font-medium text-slate-800">Gecikme sınıfları</legend>
          <p className="text-xs text-slate-500">
            Her sınıfın bitiş gününü girin; sonraki sınıf ertesi günden başlar. Son sınıf (Hukuki Takip Adayı) hukuki takip eşiğidir ve üst sınırsızdır.
          </p>
          <table className="text-sm">
            <thead className="text-left text-xs text-slate-500">
              <tr>
                <th className="py-1 pr-4 font-medium">Statü</th>
                <th className="py-1 pr-4 font-medium">Başlangıç</th>
                <th className="py-1 pr-4 font-medium">Bitiş (gün)</th>
                <th className="py-1 font-medium">Aralık</th>
              </tr>
            </thead>
            <tbody>
              {aging.classes.map((c, i) => (
                <tr key={c.code}>
                  <td className="py-1 pr-4 text-slate-800">{AGING_CLASS_LABELS[c.code]}</td>
                  <td className="py-1 pr-4 tabular-nums text-slate-600">{c.minDays}. gün</td>
                  <td className="py-1 pr-4">
                    {i === AGING_CLASS_CODES.length - 1 ? (
                      <span className="text-slate-500">sınırsız</span>
                    ) : (
                      <input
                        type="number"
                        aria-label={`${AGING_CLASS_LABELS[c.code]} bitiş günü`}
                        min={c.minDays}
                        max={MAX_AGING_DAYS}
                        value={ends[i] ?? ''}
                        onChange={(e) => setEnds((prev) => prev.map((v, j) => (j === i ? e.target.value : v)))}
                        className="w-24 rounded-md border border-slate-300 px-2 py-1"
                      />
                    )}
                  </td>
                  <td className="py-1 text-slate-600">{agingClassRangeLabel(c)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {aging.problems.length > 0 && (
            <ul role="alert" className="list-disc pl-5 text-xs text-red-700">
              {aging.problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          )}
        </fieldset>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-slate-700">Değişiklik gerekçesi (denetim kaydına yazılır)</span>
          <textarea rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} className="rounded-md border border-slate-300 px-3 py-2" />
        </label>
        {query.data.updatedAt && (
          <p className="text-xs text-slate-500">
            Son değişiklik: {DATE_TIME.format(new Date(query.data.updatedAt))} · {query.data.updatedBy?.fullName ?? '—'}
          </p>
        )}
        {save.isError && (
          <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
            {describeApiError(save.error)}
          </p>
        )}
        {saved && <p className="rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-800">Kaydedildi.</p>}
        <div className="flex justify-end">
          <button type="submit" disabled={!valid || save.isPending} className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50">
            {save.isPending ? 'Kaydediliyor…' : 'Kaydet'}
          </button>
        </div>
      </form>
    </div>
  );
}
