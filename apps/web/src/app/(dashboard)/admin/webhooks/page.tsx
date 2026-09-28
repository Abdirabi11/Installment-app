'use client';

import type { WebhookEventInput } from '@alacak-takip/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { useStepUp } from '../../_components/step-up-dialog';
import { AdminOnly } from '../_components/admin-only';
import { ADMIN_ERROR_MESSAGES, WEBHOOK_EVENT_LABELS, formatDateTime } from '../_components/labels';
import { ReasonAction } from '../../_components/reason-action';
import { CreateWebhookForm } from './_components/create-webhook-form';

import { describeApiError } from '@/lib/errors';
import { disableWebhook, listWebhooks, webhookKeys } from '@/lib/webhook-api';

export default function AdminWebhooksPage() {
  return (
    <AdminOnly>
      <WebhooksScreen />
    </AdminOnly>
  );
}

const eventLabel = (event: string): string =>
  event in WEBHOOK_EVENT_LABELS ? WEBHOOK_EVENT_LABELS[event as WebhookEventInput].label : event;

function WebhooksScreen() {
  const queryClient = useQueryClient();
  const { requestStepUp, dialog: stepUpDialog } = useStepUp();
  const [creating, setCreating] = useState(false);
  const [showDisabled, setShowDisabled] = useState(false);

  const webhooks = useQuery({ queryKey: webhookKeys.all, queryFn: listWebhooks });
  const visible = (webhooks.data ?? []).filter((w) => showDisabled || w.isActive);
  const disabledCount = (webhooks.data ?? []).filter((w) => !w.isActive).length;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Webhook Abonelikleri</h1>
          <p className="text-sm text-slate-500">Tahsilat olaylarını dış sistemlere imzalı olarak bildirir.</p>
        </div>
        {!creating && (
          <button
            type="button"
            onClick={() => setCreating(true)}
            className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
          >
            Yeni Abonelik
          </button>
        )}
      </div>

      {creating && <CreateWebhookForm requestStepUp={requestStepUp} onClose={() => setCreating(false)} />}

      {webhooks.isPending && <p className="text-sm text-slate-500">Yükleniyor…</p>}
      {webhooks.isError && (
        <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
          {describeApiError(webhooks.error, {}, 'Abonelikler yüklenemedi.')}
        </p>
      )}

      {webhooks.isSuccess && (
        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
          <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 text-sm">
            <span className="text-slate-600">
              {visible.length} abonelik gösteriliyor
            </span>
            {disabledCount > 0 && (
              <label className="flex items-center gap-2 text-slate-600">
                <input type="checkbox" checked={showDisabled} onChange={(e) => setShowDisabled(e.target.checked)} />
                Devre dışı olanları da göster ({disabledCount})
              </label>
            )}
          </div>
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-3">URL</th>
                  <th className="px-4 py-3">Olaylar</th>
                  <th className="px-4 py-3">Durum</th>
                  <th className="px-4 py-3">Oluşturulma</th>
                  <th className="px-4 py-3 text-right">İşlem</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {visible.length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-4 py-6 text-center text-slate-500">
                      Aktif webhook aboneliği yok.
                    </td>
                  </tr>
                )}
                {visible.map((w) => (
                  <tr key={w.id} className={w.isActive ? '' : 'text-slate-400'}>
                    <td className="max-w-md break-all px-4 py-3 font-mono text-xs">{w.url}</td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-1">
                        {w.events.map((e) => (
                          <span key={e} className="rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-700" title={e}>
                            {eventLabel(e)}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                          w.isActive ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-600'
                        }`}
                      >
                        {w.isActive ? 'Aktif' : 'Devre dışı'}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-slate-600">{formatDateTime(w.createdAt)}</td>
                    <td className="px-4 py-3 text-right">
                      {w.isActive && (
                        <ReasonAction
                          label="Devre Dışı Bırak"
                          title="Webhook aboneliğini devre dışı bırak"
                          description={
                            <>
                              <span className="font-mono text-xs">{w.url}</span> adresine gönderim hemen durur; bekleyen yeniden denemeler de
                              iptal olur. <strong>Bu işlem kalıcıdır</strong> — yeniden başlatmak için yeni bir abonelik (ve yeni anahtar)
                              oluşturulur.
                            </>
                          }
                          confirmLabel="Devre Dışı Bırak"
                          tone="danger"
                          run={(reason, key) => disableWebhook(w.id, reason, key)}
                          onSuccess={() => void queryClient.invalidateQueries({ queryKey: webhookKeys.all })}
                          errorMessages={ADMIN_ERROR_MESSAGES}
                        />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {stepUpDialog}
    </div>
  );
}
