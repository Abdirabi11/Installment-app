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






export const issueRefund = async (input: IssueRefundRequest, idempotencyKey: string): Promise<RefundDto> => {
  const response = await apiClient.post<RefundDto>('/refunds', input, {
    headers: { 'Idempotency-Key': idempotencyKey },
  });
  return response.data;
};
