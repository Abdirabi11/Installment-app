'use client';

import { receivableTypeSchema, type ReceivableTypeInput } from '@alacak-takip/shared';
import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { z } from 'zod';

const TYPE_LABELS: Record<ReceivableTypeInput, string> = {
  TREATMENT: 'Tedavi',
  PRODUCT: 'Ürün',
  SERVICE: 'Hizmet',
  CURRENT_ACCOUNT: 'Cari Hesap',
  CONTRACT: 'Sözleşme',
  OTHER: 'Diğer',
};

// Amounts here are major-unit decimal strings ("1500.00"), not
// minorUnitsSchema's digit-only minor-unit string — that conversion
// (money-input.ts's parseMajorAmountToMinorUnits) happens once, when the
// wizard builds the actual API request, so the person filling the form
// types money the way they think about it.
export const fileStepSchema = z.object({
  type: receivableTypeSchema,
  description: z.string().max(1000).optional(),
  currency: z.string().regex(/^[A-Z]{3}$/, 'ISO 4217 kodu olmalı (ör. TRY)'),
  totalAmount: z
    .string()
    .regex(/^\d+(\.\d{1,2})?$/, 'Geçerli bir tutar girin')
    .refine((v) => Number(v) > 0, 'Tutar sıfırdan büyük olmalı'),
  downPayment: z.string().regex(/^\d+(\.\d{1,2})?$/, 'Geçerli bir tutar girin'),
  branchId: z.string().uuid('Geçerli bir şube ID girin'),
  assignedUserId: z.string().uuid('Geçerli bir kullanıcı ID girin').optional().or(z.literal('')),
});
export type FileStepValues = z.infer<typeof fileStepSchema>;

type StepFileDetailsProps = {
  defaultValues: FileStepValues;
  branchLocked: boolean;
  onNext: (values: FileStepValues) => void;
};

export function StepFileDetails({ defaultValues, branchLocked, onNext }: StepFileDetailsProps) {
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<FileStepValues>({ resolver: zodResolver(fileStepSchema), defaultValues });

  const onSubmit = handleSubmit((values) => onNext(values));

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="type" className="block text-sm font-medium text-slate-700">
            Alacak Türü
          </label>
          <select
            id="type"
            className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 shadow-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500"
            {...register('type')}
          >
            {receivableTypeSchema.options.map((type) => (
              <option key={type} value={type}>
                {TYPE_LABELS[type]}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="currency" className="block text-sm font-medium text-slate-700">
            Para Birimi
          </label>
          <input
            id="currency"
            maxLength={3}
            className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 uppercase shadow-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500"
            {...register('currency')}
          />
          {errors.currency && <p className="mt-1 text-sm text-red-600">{errors.currency.message}</p>}
        </div>
      </div>

      <div>
        <label htmlFor="description" className="block text-sm font-medium text-slate-700">
          Açıklama
        </label>
        <textarea
          id="description"
          rows={2}
          className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 shadow-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500"
          {...register('description')}
        />
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="totalAmount" className="block text-sm font-medium text-slate-700">
            Toplam Tutar
          </label>
          <input
            id="totalAmount"
            inputMode="decimal"
            placeholder="0.00"
            className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 shadow-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500"
            {...register('totalAmount')}
          />
          {errors.totalAmount && <p className="mt-1 text-sm text-red-600">{errors.totalAmount.message}</p>}
        </div>
        <div>
          <label htmlFor="downPayment" className="block text-sm font-medium text-slate-700">
            Peşinat
          </label>
          <input
            id="downPayment"
            inputMode="decimal"
            placeholder="0.00"
            className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 shadow-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500"
            {...register('downPayment')}
          />
          {errors.downPayment && <p className="mt-1 text-sm text-red-600">{errors.downPayment.message}</p>}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="branchId" className="block text-sm font-medium text-slate-700">
            Şube (ID)
          </label>
          <input
            id="branchId"
            readOnly={branchLocked}
            className={`mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 shadow-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500 ${
              branchLocked ? 'bg-slate-100 text-slate-500' : ''
            }`}
            {...register('branchId')}
          />
          {errors.branchId && <p className="mt-1 text-sm text-red-600">{errors.branchId.message}</p>}
        </div>
        <div>
          <label htmlFor="assignedUserId" className="block text-sm font-medium text-slate-700">
            Sorumlu Personel (ID)
          </label>
          <input
            id="assignedUserId"
            placeholder="Boş bırakılabilir"
            className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 shadow-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500"
            {...register('assignedUserId')}
          />
        </div>
      </div>

      <div className="flex justify-end">
        <button type="submit" className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800">
          İleri: Plan Yapılandırması
        </button>
      </div>
    </form>
  );
}
