import type { LocalDate } from '@alacak-takip/domain';
import type {
  ChannelInput,
  InteractionDraftWarning,
  InteractionOutcomeInput,
  TaskPriorityInput,
  TaskTypeInput,
} from '@alacak-takip/shared';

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

// Mirrors packages/api/src/services/interactionDraft.service.ts's
// InteractionDraftDto — a proposal from POST /interactions/draft. Nothing
// in it is saved: it pre-fills the forms the agent then submits.
export type InteractionDraft = {
  outcome: InteractionOutcomeInput;
  channel: ChannelInput | null;
  summary: string;
  promise: { promisedAt: LocalDate | null; amount: string | null; currency: string | null } | null; // amount: kuruş
  suggestedTask: { type: TaskTypeInput; dueDate: LocalDate | null; priority: TaskPriorityInput } | null;
  warnings: InteractionDraftWarning[];
  ai: { model: string; promptVersion: string };
};
