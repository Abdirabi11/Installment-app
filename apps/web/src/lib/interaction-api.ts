import type { ChannelInput, InteractionOutcomeInput } from '@alacak-takip/shared';

import { apiClient } from './api-client';
import { idempotencyHeaders } from './idempotency';
import type { Interaction, InteractionSearchResult } from './interaction-types';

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
