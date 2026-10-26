import type { PaymentMethodInput } from '@alacak-takip/shared';

import { apiClient } from './api-client';

export type IssueRefundRequest = {
  customerId: string;
  fileId: string;
  amount: string;
  currency: string;
  reason: string;
  method: PaymentMethodInput;
  accountId?: string;
  documentId?: string;
};

// Mirrors packages/api/src/services/financial.service.ts's RefundDto.
export type RefundDto = {
  id: string;
  fileId: string;
  customerId: string;
  amount: string;
  currency: string;
  refundedAt: string;
  reason: string;
  method: PaymentMethodInput;
};

// Draws from the customer's available CustomerAdvance balance (oldest
// first) in the file's currency. The screen shows that balance from
// GET /customers/:id/advances (advance-api.ts); the engine re-checks it under
// its lock (422 INSUFFICIENT_ADVANCE_BALANCE). REFUND_ISSUE — PERM+2FA:
// callers wrap this in withStepUp.
export const issueRefund = async (input: IssueRefundRequest, idempotencyKey: string): Promise<RefundDto> => {
  const response = await apiClient.post<RefundDto>('/refunds', input, {
    headers: { 'Idempotency-Key': idempotencyKey },
  });
  return response.data;
};
