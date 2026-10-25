import { EventEmitter } from 'node:events';

import { logWithContext } from '../observability/logger.js';



export type DomainEvent =
  | {
      type: 'CollectionPosted';
      payload: {
        collectionId: string;
        fileId: string;
        customerId: string;
        amount: string;
        currency: string;
        
        
        
        
        
        branchId: string;
        assignedUserId: string | null;
      };
    }
  | { type: 'CollectionCancelled'; payload: { collectionId: string; fileId: string; customerId: string; reason: string } }
  | { type: 'PlanActivated'; payload: { planId: string; fileId: string; installmentCount: number } }
  | { type: 'InstallmentOverdue'; payload: { installmentId: string; fileId: string; customerId: string; daysOverdue: number; bucket: string } }
  | { type: 'PromiseGiven'; payload: { promiseId: string; customerId: string; promisedAt: string; amount: string } }
  | { type: 'PromiseBroken'; payload: { promiseId: string; customerId: string } }
  | { type: 'RestructureRequested'; payload: { requestId: string; fileId: string; requestedById: string } }
  | { type: 'RestructureApproved'; payload: { requestId: string; fileId: string; newPlanId: string } }
  | { type: 'LegalCandidateFlagged'; payload: { fileId: string; customerId: string; overdueDays: number } }
  | { type: 'FileCompleted'; payload: { fileId: string; customerId: string } }
  | { type: 'FileCancelled'; payload: { fileId: string; customerId: string; branchId: string; assignedUserId: string | null; fromStatus: string } }
  | { type: 'RiskLevelChanged'; payload: { customerId: string; from: string; to: string; score: number } }
  | { type: 'RefundIssued'; payload: { refundId: string; fileId: string; amount: string } };

export type DomainEventType = DomainEvent['type'];
export type DomainEventOf<T extends DomainEventType> = Extract<DomainEvent, { type: T }>;






class DomainEventEmitter {
  private readonly emitter = new EventEmitter();

  on<T extends DomainEventType>(type: T, handler: (event: DomainEventOf<T>) => void | Promise<void>): void {
    this.emitter.on(type, (event: DomainEventOf<T>) => {
      
      
      
      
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
