import { paymentMethodSchema } from '@alacak-takip/shared';
import { z } from 'zod';

import { localTodayInput } from '@/lib/local-date';
import { parseMajorAmountToMinorUnits } from '@/lib/money-input';

// The form's own fields. The allocation rules themselves (INV-2/INV-3, the
// older-overdue warning, INV-7's remainder) are not re-implemented here:
// they come from allocate() in the live preview, and from the server.
export const collectionFormSchema = z.object({
  amount: z
    .string()
    .trim()
    .min(1, 'Tutar girin.')
    .refine((v) => parseMajorAmountToMinorUnits(v) !== null, 'Geçerli bir tutar girin (ör. 1.250,50).')
    .refine((v) => (parseMajorAmountToMinorUnits(v) ?? 0n) > 0n, 'Tutar sıfırdan büyük olmalıdır.'),
  paidAt: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Ödeme tarihini girin.')
    // Compared as YYYY-MM-DD strings against the agent's own calendar date.
    .refine((v) => v <= localTodayInput(), 'Ödeme tarihi ileri bir tarih olamaz.'),
  method: paymentMethodSchema,
  description: z.string().trim().max(1000, 'En fazla 1000 karakter.'),
  modeKind: z.enum(['AUTO', 'TARGETED', 'MANUAL']),
  targetedInstallmentId: z.string(),
  dispositionKind: z.enum(['', 'ADVANCE', 'OFFSET', 'REFUND']),
  offsetTargetFileId: z.string(),
  // Only asked for when a supervisor backdates past the window; the form
  // checks its length itself (see collection-form.tsx).
  backdateReason: z.string().trim().max(1000, 'En fazla 1000 karakter.'),
});

export type CollectionFormValues = z.infer<typeof collectionFormSchema>;
