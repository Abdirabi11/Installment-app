import { z } from 'zod';

import { currencySchema } from '../money/index.js';
import { minorUnitsSchema } from './file.js';
import { paymentMethodSchema } from './plan.js';

// §13.2 / REFUND_ISSUE — the amount is validated against the customer's
// available CustomerAdvance balance in the service layer, not here.
export const issueRefundSchema = z.object({
  customerId: z.string().uuid(),
  fileId: z.string().uuid(),
  amount: minorUnitsSchema,
  currency: currencySchema,
  reason: z.string().min(1).max(1000),
  method: paymentMethodSchema,
  accountId: z.string().uuid().optional(),
  documentId: z.string().uuid().optional(),
});
export type IssueRefundInput = z.infer<typeof issueRefundSchema>;

export const applyAdvanceSchema = z.object({
  advanceId: z.string().uuid(),
  fileId: z.string().uuid(),
  amount: minorUnitsSchema,
});
export type ApplyAdvanceInput = z.infer<typeof applyAdvanceSchema>;

export const cancelCollectionSchema = z.object({
  reason: z.string().min(1).max(1000),
});
export type CancelCollectionInput = z.infer<typeof cancelCollectionSchema>;
