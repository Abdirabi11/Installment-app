import { EventEmitter } from 'node:events';

import { logWithContext } from '../observability/logger.js';

// §11 — exact catalogue. Not event sourcing: the ledger is the source of
// truth, these are notifications about things that already committed.
export type DomainEvent =
  | {
      type: 'CollectionPosted';
      payload: {
        collectionId: string;
        fileId: string;
        customerId: string;
        amount: string;
        currency: string;
        // §11.2's fan-out handler needs branchId to invalidate the right
        // dashboard cache slot and to emit dashboard:invalidate to
        // branch:{id} — added here rather than looked up in the handler so
        // the handler stays a lightweight consumer of what already
        // happened, not a second query against ReceivableFile.
        branchId: string;
        assignedUserId: string | null;
      };
    }
  | { type: 'CollectionCancelled'; payload: { collectionId: string; fileId: string; customerId: string; reason: string } }
  | { type: 'PlanActivated'; payload: { planId: string; fileId: string; installmentCount: number } }
  | { type: 'InstallmentOverdue'; payload: { installmentId: string; fileId: string; customerId: string; daysOverdue: number; bucket: string } }
  | { type: 'PromiseGiven'; payload: { promiseId: string; customerId: string; branchId: string; fileId: string | null; promisedAt: string; amount: string } }
  // §23 edit / cancel of a payment promise.
  | { type: 'PromiseUpdated'; payload: { promiseId: string; customerId: string; branchId: string; fileId: string | null } }
  | { type: 'PromiseCancelled'; payload: { promiseId: string; customerId: string; branchId: string; fileId: string | null } }
  | { type: 'PromiseBroken'; payload: { promiseId: string; customerId: string } }
  | { type: 'RestructureRequested'; payload: { requestId: string; fileId: string; requestedById: string } }
  | { type: 'RestructureApproved'; payload: { requestId: string; fileId: string; newPlanId: string } }
  | { type: 'LegalCandidateFlagged'; payload: { fileId: string; customerId: string; overdueDays: number } }
  | { type: 'FileCompleted'; payload: { fileId: string; customerId: string } }
  | { type: 'FileCancelled'; payload: { fileId: string; customerId: string; branchId: string; assignedUserId: string | null; fromStatus: string } }
  // A due-date change, debt reduction or write-off (planChange.service).
  | {
      type: 'FileDebtChanged';
      payload: { fileId: string; customerId: string; branchId: string; assignedUserId: string | null; kind: 'DUE_DATE_CHANGE' | 'DEBT_REDUCTION' | 'WRITE_OFF' };
    }
  | { type: 'RiskLevelChanged'; payload: { customerId: string; from: string; to: string; score: number } }
  | { type: 'RefundIssued'; payload: { refundId: string; fileId: string; amount: string } };

export type DomainEventType = DomainEvent['type'];
export type DomainEventOf<T extends DomainEventType> = Extract<DomainEvent, { type: T }>;

// §11.1: events are emitted after commit, never inside the transaction —
// services collect pending events and flush them on success (see
// collection.service.ts's persistAndEmitEvent). This emitter is the "flush"
// step; it is not itself transactional or durable — DomainEventLog is the
// durable trail, written by the caller before calling emit().
class DomainEventEmitter {
  private readonly emitter = new EventEmitter();

  on<T extends DomainEventType>(type: T, handler: (event: DomainEventOf<T>) => void | Promise<void>): void {
    this.emitter.on(type, (event: DomainEventOf<T>) => {
      // Handlers never do work inline (§11.1) — they only ever enqueue a
      // BullMQ job. If even that throws (e.g. Redis unreachable), it must
      // not crash the process or block sibling handlers; it's logged and
      // swallowed here rather than left as an unhandled rejection.
      Promise.resolve(handler(event)).catch((err: unknown) => {
        logWithContext('error', `domain event handler failed for ${type}`, {
          error: err instanceof Error ? err.message : err,
        });
      });
    });
  }

  emit(event: DomainEvent): void {
    this.emitter.emit(event.type, event);
 }
}

export const events = new DomainEventEmitter();
