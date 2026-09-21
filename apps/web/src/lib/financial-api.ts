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

// Draws from the customer's available CustomerAdvance balance server-side —
// there is no GET endpoint to check that balance ahead of time (§ nothing
// exposes CustomerAdvance), so an amount that exceeds it surfaces as a 422
// INSUFFICIENT_ADVANCE_BALANCE from the server, not a pre-validated client
// check.
export const issueRefund = async (input: IssueRefundRequest, idempotencyKey: string): Promise<RefundDto> => {
  const response = await apiClient.post<RefundDto>('/refunds', input, {
    headers: { 'Idempotency-Key': idempotencyKey },
  });
  return response.data;
};
