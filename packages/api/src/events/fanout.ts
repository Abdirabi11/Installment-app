import { notificationQueue, promiseQueue, riskQueue, taskQueue, webhookQueue } from '../jobs/queues.js';
import { emitToBranch, emitToFile } from '../realtime/emitter.js';
import { invalidateDashboardCache } from '../services/dashboard.service.js';
import { dedupeKeyFor } from '../services/notification.service.js';
import { events } from './events.js';

const RISK_DEBOUNCE_MS = 5_000;

// §11.2 — verbatim fan-out, plus §16's "dashboard aggregates ... invalidated
// on CollectionPosted" and §21's "collection posted on an open file" /
// "dashboard invalidation" realtime events.
export const registerFanoutHandlers = (): void => {
  events.on('CollectionPosted', async (e) => {
    // The jobId debounces — ten payments for one customer in a minute
    // trigger one recomputation, not ten. §11.2's own reference code sample
    // writes this jobId as `risk:${customerId}`, but BullMQ rejects any
    // custom job id containing a colon at runtime ("Custom Id cannot
    // contain :" — colons are BullMQ's own Redis-key delimiter). Hyphen
    // instead of colon keeps the same intent (a deterministic, per-customer
    // key) without hitting that validation.
    await riskQueue.add(
      'recompute',
      { customerId: e.payload.customerId },
      { jobId: `risk-${e.payload.customerId}`, delay: RISK_DEBOUNCE_MS },
    );
    // jobId = the message's dedupe key: one receipt per collection, however
    // often this event is replayed (§17, §11.1 "handlers are idempotent").
    const receipt = { kind: 'collection-receipt' as const, collectionId: e.payload.collectionId };
    await notificationQueue.add(receipt.kind, receipt, { jobId: dedupeKeyFor(receipt) });
    await promiseQueue.add('reevaluate', { customerId: e.payload.customerId });
    await taskQueue.add('close-resolved', { fileId: e.payload.fileId });
    await webhookQueue.add('dispatch', { event: 'CollectionPosted', payload: e.payload });
    // A cheap Redis SCAN+DEL, not a queued job — §11.1's "handlers enqueue a
    // job and return" is there to keep slow work (email, PDF, webhook HTTP
    // calls) off the event path; clearing a handful of cache keys is not
    // that kind of work.
    await invalidateDashboardCache(e.payload.branchId, e.payload.assignedUserId ?? undefined);
    emitToFile(e.payload.fileId, 'collection:posted', e.payload);
    emitToBranch(e.payload.branchId, 'dashboard:invalidate', {});
  });

  // collection.service.ts's cancelCollection already emits this event
  // (persistAndEmitEvent), but no handler was registered for it — nothing
  // reached a socket. Scoped to exactly what §21 asks for here (the file
  // room hears about its own cancellation); CollectionPosted's other
  // side effects (risk recompute, notifications, promise re-evaluation,
  // task closing, webhook, dashboard cache) are a separate product
  // decision for cancellations, not assumed here.
  events.on('CollectionCancelled', (e) => {
    emitToFile(e.payload.fileId, 'collection:cancelled', e.payload);
  });
};
