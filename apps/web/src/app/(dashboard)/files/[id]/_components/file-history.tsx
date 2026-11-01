'use client';

import { CHANGE_REQUEST_KIND_LABELS, CHANGE_REQUEST_STATUS_LABELS, PLAN_CHANGE_KIND_LABELS, type ChangeRequestDto, type PlanChangeKind } from '@alacak-takip/shared';
import { Fragment, useState } from 'react';

import { formatMinorUnits } from '@/lib/money-format';
import type { PlanVersion } from '@/lib/plan-types';

const DATE_TIME = new Intl.DateTimeFormat('tr-TR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Istanbul' });
const when = (iso: string | null): string => (iso ? DATE_TIME.format(new Date(iso)) : '—');

const STATUS_TONE: Record<string, string> = {
  PENDING: 'bg-amber-100 text-amber-900',
  APPROVED: 'bg-emerald-100 text-emerald-800',
  REJECTED: 'bg-red-100 text-red-800',
  CANCELLED: 'bg-slate-100 text-slate-600',
  STALE: 'bg-slate-200 text-slate-700',
};

// Dosya Geçmişi (§24 "Eski plan geçmişte korunmalıdır", §41.3): every plan
// version that was in force — why it exists, who asked, who approved, when
// and why — with its lines, and every change request on the file.
export function FileHistory({ versions, requests, currency }: { versions: PlanVersion[]; requests: ChangeRequestDto[]; currency: string }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const money = (v: string | bigint): string => formatMinorUnits(v, currency);
  return (
    <div className="flex flex-col gap-4">
      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white shadow-sm">
        <table className="min-w-full divide-y divide-slate-200 text-sm">
          <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-4 py-3">Sürüm</th>
              <th className="px-4 py-3">Değişiklik</th>
              <th className="px-4 py-3">Tarih</th>
              <th className="px-4 py-3">Talep Eden</th>
              <th className="px-4 py-3">Onaylayan</th>
              <th className="px-4 py-3">Gerekçe</th>
              <th className="px-4 py-3 text-right">Toplam</th>
              <th className="px-4 py-3" />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {versions.map((v) => {
              const total = v.installments.reduce((s, i) => s + BigInt(i.amount), 0n);
              const isOpen = openId === v.id;
              return (
                <Fragment key={v.id}>
                  <tr>
                    <td className="px-4 py-2 font-medium text-slate-900">
                      v{v.version}
                      {v.status === 'ACTIVE' && <span className="ml-2 rounded-full bg-emerald-100 px-2 py-0.5 text-xs text-emerald-800">Aktif</span>}
                    </td>
                    <td className="px-4 py-2">{PLAN_CHANGE_KIND_LABELS[v.changeKind as PlanChangeKind] ?? v.changeKind}</td>
                    <td className="px-4 py-2 text-slate-600">{when(v.activatedAt)}</td>
                    <td className="px-4 py-2 text-slate-600">{v.changeRequest?.requestedBy.fullName ?? (v.changeKind === 'INITIAL' ? '—' : (v.changedBy?.fullName ?? '—'))}</td>
                    <td className="px-4 py-2 text-slate-600">{v.changeRequest?.decidedBy?.fullName ?? (v.changeKind === 'INITIAL' ? '—' : (v.changedBy?.fullName ?? '—'))}</td>
                    <td className="max-w-xs px-4 py-2 text-slate-600">{v.changeRequest?.reason ?? v.changeReason ?? '—'}</td>
                    <td className="px-4 py-2 text-right text-slate-900">{money(total)}</td>
                    <td className="px-4 py-2 text-right">
                      <button type="button" onClick={() => setOpenId(isOpen ? null : v.id)} className="text-xs font-medium text-slate-600 underline-offset-2 hover:underline" aria-expanded={isOpen}>
                        {isOpen ? 'Gizle' : 'Taksitler'}
                      </button>
                    </td>
                  </tr>
                  {isOpen && (
                    <tr>
                      <td colSpan={8} className="bg-slate-50 px-4 py-2">
                        {v.installments.length === 0 ? (
                          <p className="text-xs text-slate-500">Bu sürümde açık taksit yok.</p>
                        ) : (
                          <table className="text-xs">
                            <tbody>
                              {v.installments.map((i) => (
                                <tr key={i.id}>
                                  <td className="pr-4 text-slate-500">{i.seq}.</td>
                                  <td className="pr-4">{new Date(i.dueDate).toLocaleDateString('tr-TR', { timeZone: 'UTC' })}</td>
                                  <td className="pr-4 text-right">{money(i.amount)}</td>
                                  <td className="text-slate-500">ödenen {money(i.paidAmount)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        )}
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>

      <h3 className="text-sm font-semibold text-slate-900">Talepler</h3>
      {requests.length === 0 ? (
        <p className="text-sm text-slate-500">Bu dosyada talep yok.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white shadow-sm">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-3">Tür</th>
                <th className="px-4 py-3">Durum</th>
                <th className="px-4 py-3">Talep Eden</th>
                <th className="px-4 py-3">Talep Tarihi</th>
                <th className="px-4 py-3">Karar Veren</th>
                <th className="px-4 py-3">Karar Tarihi</th>
                <th className="px-4 py-3">Gerekçe / Not</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {requests.map((r) => (
                <tr key={r.id}>
                  <td className="px-4 py-2">{CHANGE_REQUEST_KIND_LABELS[r.kind]}</td>
                  <td className="px-4 py-2">
                    <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_TONE[r.status] ?? ''}`}>{CHANGE_REQUEST_STATUS_LABELS[r.status]}</span>
                  </td>
                  <td className="px-4 py-2 text-slate-600">{r.requestedBy.fullName ?? '—'}</td>
                  <td className="px-4 py-2 text-slate-600">{when(r.requestedAt)}</td>
                  <td className="px-4 py-2 text-slate-600">{r.decidedBy?.fullName ?? '—'}</td>
                  <td className="px-4 py-2 text-slate-600">{when(r.decidedAt)}</td>
                  <td className="max-w-xs px-4 py-2 text-slate-600">
                    {r.reason}
                    {r.decisionNote && <span className="block text-xs text-slate-500">Not: {r.decisionNote}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
