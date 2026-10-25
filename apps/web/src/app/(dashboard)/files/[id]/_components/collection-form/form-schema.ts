import { paymentMethodSchema } from '@alacak-takip/shared';
import { z } from 'zod';

import { localTodayInput } from '@/lib/local-date';
import { parseMajorAmountToMinorUnits } from '@/lib/money-input';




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
    
    .refine((v) => v <= localTodayInput(), 'Ödeme tarihi ileri bir tarih olamaz.'),
  method: paymentMethodSchema,
  description: z.string().trim().max(1000, 'En fazla 1000 karakter.'),
  modeKind: z.enum(['AUTO', 'TARGETED', 'MANUAL']),
  targetedInstallmentId: z.string(),
  dispositionKind: z.enum(['', 'ADVANCE', 'OFFSET', 'REFUND']),
  offsetTargetFileId: z.string(),
  
  
  backdateReason: z.string().trim().max(1000, 'En fazla 1000 karakter.'),
});

export type CollectionFormValues = z.infer<typeof collectionFormSchema>;
