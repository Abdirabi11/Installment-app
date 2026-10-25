import { notificationQueue, promiseQueue, riskQueue, taskQueue } from '../jobs/queues.js';
import { getTraceContext } from '../middlewares/traceContext.js';
import { emitToBranch, emitToFile } from '../realtime/emitter.js';
import { invalidateDashboardCache } from '../services/dashboard.service.js';
import { dedupeKeyFor } from '../services/notification.service.js';
import { buildEnvelope, enqueueWebhookEvent } from '../webhooks/webhook.service.js';
import { events } from './events.js';

const RISK_DEBOUNCE_MS = 5_000;




export const registerFanoutHandlers = (): void => {
  events.on('CollectionPosted', async (e) => {
    
    
    
    
    
    
    
    await riskQueue.add(
      'recompute',
      { customerId: e.payload.customerId },
      { jobId: `risk-${e.payload.customerId}`, delay: RISK_DEBOUNCE_MS },
    );
    
    
    const receipt = { kind: 'collection-receipt' as const, collectionId: e.payload.collectionId };
    await notificationQueue.add(receipt.kind, receipt, { jobId: dedupeKeyFor(receipt) });
    await promiseQueue.add('reevaluate', { customerId: e.payload.customerId });
    await taskQueue.add('close-resolved', { fileId: e.payload.fileId });
    
    
    await enqueueWebhookEvent(
      buildEnvelope(`collection-posted-${e.payload.collectionId}`, 'CollectionPosted', e.payload, new Date(), getTraceContext()?.requestId ?? null),
    );
    
    
    
    
    await invalidateDashboardCache(e.payload.branchId, e.payload.assignedUserId ?? undefined);
    emitToFile(e.payload.fileId, 'collection:posted', e.payload);
    emitToBranch(e.payload.branchId, 'dashboard:invalidate', {});
  });

  
  
  
  
  
  
  
  
  
  
  
  events.on('CollectionCancelled', async (e) => {
    emitToFile(e.payload.fileId, 'collection:cancelled', e.payload);
    const { collectionId, fileId, customerId } = e.payload;
    await enqueueWebhookEvent(
      buildEnvelope(
        `collection-cancelled-${collectionId}`,
        'CollectionCancelled',
        { collectionId, fileId, customerId },
        new Date(),
        getTraceContext()?.requestId ?? null,
      ),
    );
  });

  
  
  events.on('FileCancelled', async (e) => {
    await invalidateDashboardCache(e.payload.branchId, e.payload.assignedUserId ?? undefined);
    emitToFile(e.payload.fileId, 'file:cancelled', { fileId: e.payload.fileId });
    emitToBranch(e.payload.branchId, 'dashboard:invalidate', {});
  });
};
