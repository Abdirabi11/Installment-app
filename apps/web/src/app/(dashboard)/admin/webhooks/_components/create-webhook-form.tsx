'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { createWebhookSubscriptionSchema, webhookEventSchema, type CreateWebhookSubscriptionInput } from '@alacak-takip/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useForm } from 'react-hook-form';

import { WEBHOOK_EVENT_LABELS } from '../../_components/labels';
import { OneTimeSecret } from '../../_components/one-time-secret';

import { describeApiError, getApiErrorCode, getApiErrorMessage, getValidationIssues } from '@/lib/errors';
import { useIdempotencyKey } from '@/lib/idempotency';
import { withStepUp } from '@/lib/step-up';
import { createWebhook, webhookKeys } from '@/lib/webhook-api';

type CreateWebhookFormProps = {
  requestStepUp: () => Promise<void>;
  onClose: () => void;
};

// §19 — CREATE_WEBHOOK needs a fresh TOTP step-up: the first POST comes
// back 403 STEP_UP_REQUIRED (before anything is created), withStepUp opens
// the code prompt, and the same request — same Idempotency-Key — is sent
// again. The signing secret in the response is shown once.
export function CreateWebhookForm({ requestStepUp, onClose }: CreateWebhookFormProps) {
  const queryClient = useQueryClient();
  const { key, renew } = useIdempotencyKey();
  const [formError, setFormError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    setError,
    formState: { errors },
  } = useForm<CreateWebhookSubscriptionInput>({
    resolver: zodResolver(createWebhookSubscriptionSchema),
    defaultValues: { url: 'https://', events: [] },
  });

  const mutation = useMutation({
    mutationFn: (values: CreateWebhookSubscriptionInput) => withStepUp(() => createWebhook(values, key), requestStepUp),
    onSuccess: () => {
      renew();
      void queryClient.invalidateQueries({ queryKey: webhookKeys.all });
    },
    onError: (error) => {
      if (getApiErrorCode(error) === 'WEBHOOK_URL_NOT_ALLOWED') {
        // The server says exactly why (https only, private address, …).
        setError('url', { message: `Bu adres kabul edilmiyor: ${getApiErrorMessage(error)}` });
        setFormError(null);
        return;
      }
      const issues = getValidationIssues(error).filter((i) => i.field === 'url' || i.field === 'events');
      for (const issue of issues) setError(issue.field as 'url' | 'events', { message: issue.message });
      setFormError(issues.length > 0 ? null : describeApiError(error));
    },
  });

  const finish = (): void => {
    mutation.reset(); // drops the secret
    onClose();
  };

  if (mutation.isSuccess) {
    return (
      <OneTimeSecret title="Webhook aboneliği oluşturuldu" label="İmzalama anahtarı (HMAC secret)" value={mutation.data.secret} onDone={finish}>
        <p>Anahtarı alıcı sistemin yöneticisine güvenli bir kanaldan iletin. Alıcı her isteği şöyle doğrulamalıdır:</p>
        <ul className="mt-1 list-inside list-disc space-y-0.5">
          <li>
            <code>X-Signature</code> = <code>sha256=</code> + HMAC-SHA256(anahtar, <code>X-Timestamp</code> + ham gövde) (hex)
          </li>
          <li>
            <code>X-Timestamp</code> kendi saatinden 5 dakikadan fazla sapıyorsa reddet (tekrar saldırısı)
          </li>
          <li>
            Aynı <code>X-Webhook-Id</code> ikinci kez gelirse yok say (en az bir kez teslim)
          </li>
        </ul>
      </OneTimeSecret>
    );
  }

  return (
    <form
      noValidate
      onSubmit={handleSubmit((values) => {
        setFormError(null);
        mutation.mutate(values);
      })}
      className="flex flex-col gap-4 rounded-lg border border-slate-200 bg-white p-5 shadow-sm"
    >
      <div>
        <h2 className="font-semibold text-slate-900">Yeni Webhook Aboneliği</h2>
        <p className="text-sm text-slate-500">
          Seçilen olaylar imzalı bir HTTPS POST ile bu adrese gönderilir. Oluşturmak için kimlik doğrulama kodunuz istenir.
        </p>
      </div>

      <div>
        <label htmlFor="webhook-url" className="block text-sm font-medium text-slate-700">
          Alıcı URL
        </label>
        <input
          id="webhook-url"
          type="url"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          placeholder="https://erp.ornek.com/webhooks/alacak-takip"
          className={`mt-1 block w-full rounded-md border px-3 py-2 font-mono text-sm shadow-sm focus:outline-none focus:ring-1 ${
            errors.url ? 'border-red-400 focus:ring-red-400' : 'border-slate-300 focus:border-slate-500 focus:ring-slate-500'
          }`}
          {...register('url')}
        />
        {errors.url && <p className="mt-1 text-sm text-red-600">{errors.url.message}</p>}
        <p className="mt-1 text-xs text-slate-500">Yalnızca HTTPS; iç ağ adresleri (localhost, 10.x, 192.168.x …) reddedilir.</p>
      </div>

      <fieldset>
        <legend className="text-sm font-medium text-slate-700">Olaylar</legend>
        <div className="mt-2 flex flex-col gap-2">
          {webhookEventSchema.options.map((event) => (
            <label key={event} className="flex items-start gap-2 text-sm">
              <input type="checkbox" value={event} className="mt-0.5" {...register('events')} />
              <span>
                <span className="font-medium text-slate-800">{WEBHOOK_EVENT_LABELS[event].label}</span>{' '}
                <code className="text-xs text-slate-500">{event}</code>
                <span className="block text-xs text-slate-500">{WEBHOOK_EVENT_LABELS[event].description}</span>
              </span>
            </label>
          ))}
        </div>
        {errors.events && <p className="mt-1 text-sm text-red-600">En az bir olay seçin.</p>}
      </fieldset>

      {formError && (
        <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
          {formError}
        </p>
      )}

      <div className="flex justify-end gap-2">
        <button
          type="button"
          onClick={finish}
          disabled={mutation.isPending}
          className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
        >
          Vazgeç
        </button>
        <button
          type="submit"
          disabled={mutation.isPending}
          className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60"
        >
          {mutation.isPending ? 'Oluşturuluyor…' : 'Abonelik Oluştur'}
        </button>
      </div>
    </form>
  );
}
