import type { ChannelInput, InteractionOutcomeInput } from '@alacak-takip/shared';

// Mirrors packages/api/src/services/interaction.service.ts's InteractionDto.
export type Interaction = {
  id: string;
  customerId: string;
  fileId: string | null;
  taskId: string | null;
  channel: ChannelInput;
  outcome: InteractionOutcomeInput;
  note: string | null;
  userId: string;
  userName: string | null;
  occurredAt: string;
};

export type InteractionSearchResult = { items: Interaction[]; total: number; page: number; pageSize: number };
