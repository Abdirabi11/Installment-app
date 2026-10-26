import type { CreateWebhookSubscriptionInput } from '@alacak-takip/shared';

import type { CreateWebhookResult, WebhookSubscription } from './admin-types';
import { apiClient } from './api-client';
import { idempotencyHeaders } from './idempotency';

// §19 outbound webhook subscriptions — SYSTEM_ADMIN only. Creating needs a
// fresh TOTP step-up (CREATE_WEBHOOK; callers wrap it in withStepUp) and is
// the only response that ever carries the signing secret. Disabling is
// permanent and needs no step-up.

export const webhookKeys = { all: ['admin-webhooks'] as const };

export const listWebhooks = async (): Promise<WebhookSubscription[]> =>
  (await apiClient.get<{ items: WebhookSubscription[] }>('/admin/webhooks')).data.items;

export const createWebhook = async (input: CreateWebhookSubscriptionInput, idempotencyKey: string): Promise<CreateWebhookResult> =>
  (await apiClient.post<CreateWebhookResult>('/admin/webhooks', input, idempotencyHeaders(idempotencyKey))).data;

export const disableWebhook = async (webhookId: string, reason: string, idempotencyKey: string): Promise<WebhookSubscription> =>
  (await apiClient.post<WebhookSubscription>(`/admin/webhooks/${webhookId}/disable`, { reason }, idempotencyHeaders(idempotencyKey))).data;
