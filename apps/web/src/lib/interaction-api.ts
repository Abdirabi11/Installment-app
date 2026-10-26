import type { ChannelInput, InteractionOutcomeInput } from '@alacak-takip/shared';

import { apiClient } from './api-client';
import { idempotencyHeaders } from './idempotency';
import type { Interaction, InteractionDraft, InteractionSearchResult } from './interaction-types';

export type CreateInteractionRequest = {
  customerId: string;
  fileId?: string;
  taskId?: string;
  channel: ChannelInput;
  outcome: InteractionOutcomeInput;
  note?: string;
  occurredAt?: string; // ISO instant
};

export const searchInteractions = async (params: { customerId: string; fileId?: string; page?: number; pageSize?: number }): Promise<InteractionSearchResult> =>
  (await apiClient.get<InteractionSearchResult>('/interactions', { params })).data;

export const createInteraction = async (input: CreateInteractionRequest, idempotencyKey: string): Promise<Interaction> =>
  (await apiClient.post<Interaction>('/interactions', input, idempotencyHeaders(idempotencyKey))).data;

// Görüşme Asistanı. The draft call writes nothing, so it carries no
// idempotency key — a retried draft is just another proposal.
export const getAiAssistAvailability = async (): Promise<{ enabled: boolean }> =>
  (await apiClient.get<{ enabled: boolean }>('/interactions/draft/availability')).data;

export const draftInteraction = async (input: { customerId: string; fileId?: string; rawNote: string }): Promise<InteractionDraft> =>
  (await apiClient.post<InteractionDraft>('/interactions/draft', input)).data;
