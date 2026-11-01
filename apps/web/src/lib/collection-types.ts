import type { LocalDateInput, PaymentMethodInput } from '@alacak-takip/shared';
import type { ListFilterParams } from './list-filters';

// allocationModeSchema/remainderDispositionSchema (packages/shared) with
// their MANUAL split amounts and everything else already a plain
// string/uuid — no bigint fields to re-type here, unlike CreateFileRequest.
export type AllocationModeRequest =
  | { kind: 'AUTO' }
  | { kind: 'TARGETED'; installmentId: string }
  | { kind: 'MANUAL'; splits: Array<{ installmentId: string; amount: string }> };

export type RemainderDispositionRequest = { kind: 'ADVANCE' } | { kind: 'REFUND' } | { kind: 'OFFSET'; targetFileId: string };

export type PostCollectionRequest = {
  amount: string;
  paidAt: LocalDateInput;
  method: PaymentMethodInput;
  accountId?: string;
  description?: string;
  mode: AllocationModeRequest;
  remainderDisposition?: RemainderDispositionRequest;
  targetedAcknowledged?: boolean;
};

// Mirrors packages/api/src/services/collection.service.ts's CollectionDto.
export type CollectionDto = {
  id: string;
  receiptNo: string;
  fileId: string;
  customerId: string;
  amount: string;
  currency: string;
  paidAt: string;
  method: PaymentMethodInput;
  isDownPayment: boolean;
  cancelledAt: string | null;
  replacesId: string | null;
  allocations: Array<{ installmentId: string; amount: string }>;
  remainder: string;
  warnings: Array<{ code: string; message: string }>;
};

export type CancelCollectionResult = { collectionId: string; cancelledAt: string };

// Mirrors packages/api/src/services/collection.service.ts's
// CollectionListItem — a leaner shape than CollectionDto above (no
// allocations/remainder/warnings, which are transient results of the
// allocation computed at post time, not stored columns).
export type CollectionListItem = {
  id: string;
  receiptNo: string;
  fileId: string;
  fileNo: string;
  customerId: string;
  customerName: string; // Hasta Adı
  amount: string;
  currency: string;
  paidAt: string;
  method: PaymentMethodInput;
  isDownPayment: boolean;
  description: string | null;
  cancelledAt: string | null;
  replacesId: string | null;
};

export type CollectionSearchResult = { items: CollectionListItem[]; total: number; page: number; pageSize: number };

export type CollectionSearchParams = ListFilterParams & {
  staffId?: string;
  fileId?: string;
  customerId?: string;
  cancelled?: boolean;
  type?: 'TEDAVI' | 'ORTODONTI';
  page?: number;
  pageSize?: number;
};

export type CorrectionBlocker =
  | 'COLLECTION_ALREADY_CANCELLED'
  | 'DOWN_PAYMENT_NOT_CANCELLABLE'
  | 'ADVANCE_FUNDED_COLLECTION_NOT_CANCELLABLE'
  | 'COLLECTION_ADVANCE_IN_USE'
  | 'NO_ACTIVE_PLAN'
  | 'FILE_WRITTEN_OFF';

// Mirrors packages/api/src/services/financialReads.service.ts's CollectionDetailDto.
export type CollectionDetail = CollectionListItem & {
  fundedByAdvanceId: string | null;
  allocations: Array<{ installmentId: string; amount: string }>;
  bankedAdvance: { amount: string; usedAmount: string; voided: boolean } | null;
  correctionBlockers: CorrectionBlocker[];
};
