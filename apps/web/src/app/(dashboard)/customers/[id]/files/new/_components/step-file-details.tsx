'use client';

import { receivableTypeSchema, type ReceivableTypeInput } from '@alacak-takip/shared';
import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { z } from 'zod';

import { useBranchOptions, useStaffOptions } from '@/lib/lookup-api';
import { parseMajorAmountToMinorUnits } from '@/lib/money-input';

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
  // Turkish input accepted (1.250,50 or 1250.50) — parsed exactly, no floats.
  totalAmount: z
    .string()
    .refine((v) => parseMajorAmountToMinorUnits(v) !== null, 'Geçerli bir tutar girin (ör. 1.250,50)')
    .refine((v) => (parseMajorAmountToMinorUnits(v) ?? 0n) > 0n, 'Tutar sıfırdan büyük olmalı'),
  downPayment: z.string().refine((v) => v.trim() === '' || parseMajorAmountToMinorUnits(v) !== null, 'Geçerli bir tutar girin (ör. 1.250,50)'),
  branchId: z.string().uuid('Bir şube seçin'),
  assignedUserId: z.string().uuid('Geçerli bir personel seçin').optional().or(z.literal('')),
}).refine(
  (v) => {
    const total = parseMajorAmountToMinorUnits(v.totalAmount);
    const down = v.downPayment.trim() === '' ? 0n : parseMajorAmountToMinorUnits(v.downPayment);
    return total === null || down === null || down < total;
  },
  { message: 'Peşinat toplam tutardan az olmalı — tamamı peşin ödenen satış için taksit dosyası açılmaz.', path: ['downPayment'] },
);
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
    watch,
    setValue,
    formState: { errors },
  } = useForm<FileStepValues>({ resolver: zodResolver(fileStepSchema), defaultValues });

  // New files go to active branches and active staff only; the assignee
  // list follows the chosen branch.
  const branches = useBranchOptions();
  const staff = useStaffOptions();
  const selectedBranchId = watch('branchId');
  const lookupsReady = branches.isSuccess && staff.isSuccess;
  const lookupsFailed = branches.isError || staff.isError;
  const branchOptions = (branches.data ?? []).filter((b) => b.isActive && (!branchLocked || b.id === defaultValues.branchId));
  const staffOptions = (staff.data ?? []).filter((s) => s.isActive && (!selectedBranchId || s.branchId === selectedBranchId));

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
            placeholder="0,00"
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
            placeholder="0,00"
            className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 shadow-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500"
            {...register('downPayment')}
          />
          {errors.downPayment && <p className="mt-1 text-sm text-red-600">{errors.downPayment.message}</p>}
        </div>
      </div>

      {/* Mounted only once the names are loaded: a native <select> takes its
          default value at mount, before which the option would not exist. */}
      {lookupsFailed ? (
        <p role="alert" className="text-sm text-red-600">
          Şube ve personel listesi yüklenemedi. Sayfayı yenileyip tekrar deneyin.
        </p>
      ) : !lookupsReady ? (
        <p className="text-sm text-slate-500">Şube ve personel listesi yükleniyor…</p>
      ) : (
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="branchId" className="block text-sm font-medium text-slate-700">
            Şube
          </label>
          {/* A locked branch is still a real <select> (not disabled — disabled
              fields drop out of the submitted values), offering only itself. */}
          <select
            id="branchId"
            className={`mt-1 block w-full rounded-md border border-slate-300 bg-white px-3 py-2 shadow-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500 ${branchLocked ? 'bg-slate-100 text-slate-500' : ''}`}
            {...register('branchId', { onChange: () => setValue('assignedUserId', '') })}
          >
            {!branchLocked && <option value="">Şube seçin</option>}
            {branchOptions.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
          {errors.branchId && <p className="mt-1 text-sm text-red-600">{errors.branchId.message}</p>}
        </div>
        <div>
          <label htmlFor="assignedUserId" className="block text-sm font-medium text-slate-700">
            Sorumlu Personel
          </label>
          <select id="assignedUserId" className="mt-1 block w-full rounded-md border border-slate-300 bg-white px-3 py-2 shadow-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500" {...register('assignedUserId')}>
            <option value="">Atanmamış</option>
            {staffOptions.map((s) => (
              <option key={s.id} value={s.id}>
                {s.fullName}
                {s.role === 'BRANCH_MANAGER' ? ' — Şube Müdürü' : ''}
              </option>
            ))}
          </select>
          {errors.assignedUserId && <p className="mt-1 text-sm text-red-600">{errors.assignedUserId.message}</p>}
        </div>
      </div>
      )}

      <div className="flex justify-end">
        <button type="submit" className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800">
          İleri: Plan Yapılandırması
        </button>
      </div>
    </form>
  );
}
