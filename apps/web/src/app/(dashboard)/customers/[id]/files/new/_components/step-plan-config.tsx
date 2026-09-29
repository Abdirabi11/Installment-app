'use client';

import { intervalTypeSchema, planTypeSchema, type IntervalTypeInput, type PlanTypeInput } from '@alacak-takip/shared';
import { zodResolver } from '@hookform/resolvers/zod';
import { useFieldArray, useForm } from 'react-hook-form';
import { z } from 'zod';

import { parseMajorAmountToMinorUnits } from '@/lib/money-input';

const PLAN_TYPE_LABELS: Record<PlanTypeInput, string> = {
  EQUAL: 'Eşit Taksit',
  CUSTOM: 'Özel',
  HYBRID: 'Karma',
};

const INTERVAL_LABELS: Record<IntervalTypeInput, string> = {
  WEEKLY: 'Haftalık',
  BIWEEKLY: 'İki Haftalık',
  MONTHLY: 'Aylık',
  BIMONTHLY: 'İki Aylık',
  QUARTERLY: 'Üç Aylık',
  CUSTOM: 'Özel',
};

// A month-based interval is exactly where generateSchedule (@alacak-takip/
// domain) needs a fixedDueDay anchor — WEEKLY/BIWEEKLY step by days and
// don't use one; CUSTOM has no automatic stepping at all.
const MONTH_BASED_INTERVALS: readonly IntervalTypeInput[] = ['MONTHLY', 'BIMONTHLY', 'QUARTERLY'];

// Structural validation only (required fields present, sane shapes). The
// actual domain rules — customLines count matching, ascending dates,
// leading lines fitting under count, HYBRID's date ordering — are exactly
// generateSchedule's own guards (packages/domain/src/schedule/schedule.ts);
// duplicating them here would just be a second, driftable copy of the same
// rules. The preview step (step-preview.tsx) calls that real function and
// surfaces its Result error directly.
export const planStepSchema = z.object({
  planType: planTypeSchema,
  count: z.number().int().positive(),
  intervalType: intervalTypeSchema,
  firstDueDate: z.string().min(1, 'Tarih gerekli'),
  fixedDueDay: z.string(),
  customLines: z.array(z.object({ dueDate: z.string().min(1, 'Tarih gerekli'), amount: z.string().refine((v) => (parseMajorAmountToMinorUnits(v) ?? 0n) > 0n, 'Geçerli bir tutar girin (ör. 1.250,50)') })),
});
export type PlanStepValues = z.infer<typeof planStepSchema>;

type StepPlanConfigProps = {
  defaultValues: PlanStepValues;
  onBack: (values: PlanStepValues) => void;
  onNext: (values: PlanStepValues) => void;
};

export function StepPlanConfig({ defaultValues, onBack, onNext }: StepPlanConfigProps) {
  const {
    register,
    handleSubmit,
    watch,
    getValues,
    control,
    formState: { errors },
  } = useForm<PlanStepValues>({ resolver: zodResolver(planStepSchema), defaultValues });

  const { fields, append, remove } = useFieldArray({ control, name: 'customLines' });
  const planType = watch('planType');
  const intervalType = watch('intervalType');

  const needsCustomLines = planType === 'CUSTOM' || planType === 'HYBRID';
  const needsInterval = planType === 'EQUAL' || planType === 'HYBRID';
  const needsFixedDueDay = needsInterval && MONTH_BASED_INTERVALS.includes(intervalType);
  const intervalOptions = intervalTypeSchema.options.filter((i) => i !== 'CUSTOM');

  const onSubmit = handleSubmit((values) => onNext(values));

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="planType" className="block text-sm font-medium text-slate-700">
            Plan Türü
          </label>
          <select
            id="planType"
            className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 shadow-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500"
            {...register('planType')}
          >
            {planTypeSchema.options.map((type) => (
              <option key={type} value={type}>
                {PLAN_TYPE_LABELS[type]}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="count" className="block text-sm font-medium text-slate-700">
            Toplam Taksit Sayısı
          </label>
          <input
            id="count"
            type="number"
            min={1}
            className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 shadow-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500"
            {...register('count', { valueAsNumber: true })}
          />
          {errors.count && <p className="mt-1 text-sm text-red-600">{errors.count.message}</p>}
        </div>
      </div>

      {needsInterval && (
        <div className="rounded-md border border-slate-200 p-4">
          <p className="mb-3 text-sm font-medium text-slate-700">
            {planType === 'HYBRID' ? 'Eşit Taksit Kuyruğu Aralığı' : 'Taksit Aralığı'}
          </p>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label htmlFor="intervalType" className="block text-sm font-medium text-slate-700">
                Aralık
              </label>
              <select
                id="intervalType"
                className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 shadow-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500"
                {...register('intervalType')}
              >
                {intervalOptions.map((interval) => (
                  <option key={interval} value={interval}>
                    {INTERVAL_LABELS[interval]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="firstDueDate" className="block text-sm font-medium text-slate-700">
                İlk Vade Tarihi
              </label>
              <input
                id="firstDueDate"
                type="date"
                className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 shadow-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500"
                {...register('firstDueDate')}
              />
              {errors.firstDueDate && <p className="mt-1 text-sm text-red-600">{errors.firstDueDate.message}</p>}
            </div>
            {needsFixedDueDay && (
              <div>
                <label htmlFor="fixedDueDay" className="block text-sm font-medium text-slate-700">
                  Sabit Vade Günü
                </label>
                <input
                  id="fixedDueDay"
                  type="number"
                  min={1}
                  max={31}
                  placeholder="İlk tarihin günü"
                  className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 shadow-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500"
                  {...register('fixedDueDay')}
                />
                <p className="mt-1 text-xs text-slate-500">Boş bırakılırsa ilk vade tarihinin günü kullanılır.</p>
              </div>
            )}
          </div>
        </div>
      )}

      {needsCustomLines && (
        <div className="rounded-md border border-slate-200 p-4">
          <div className="mb-3 flex items-center justify-between">
            <p className="text-sm font-medium text-slate-700">
              {planType === 'HYBRID' ? 'Baştaki Özel Taksitler' : 'Taksit Satırları'}
            </p>
            <button
              type="button"
              onClick={() => append({ dueDate: '', amount: '' })}
              className="rounded-md border border-slate-300 px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              + Satır Ekle
            </button>
          </div>

          <div className="flex flex-col gap-2">
            {fields.length === 0 && <p className="text-sm text-slate-400">Henüz satır eklenmedi.</p>}
            {fields.map((field, index) => (
              <div key={field.id} className="flex items-center gap-2">
                <input
                  type="date"
                  className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
                  {...register(`customLines.${index}.dueDate` as const)}
                />
                <input
                  type="text"
                  inputMode="decimal"
                  placeholder="0,00"
                  className="w-32 rounded-md border border-slate-300 px-2 py-1.5 text-sm"
                  {...register(`customLines.${index}.amount` as const)}
                />
                <button
                  type="button"
                  onClick={() => remove(index)}
                  className="text-sm text-red-600 hover:underline"
                >
                  Sil
                </button>
                {errors.customLines?.[index] && (
                  <p className="text-xs text-red-600">
                    {errors.customLines[index]?.dueDate?.message ?? errors.customLines[index]?.amount?.message}
                  </p>
                )}
              </div>
            ))}
          </div>
          {planType === 'CUSTOM' && (
            <p className="mt-2 text-xs text-slate-500">Satır sayısı, toplam taksit sayısı ile eşleşmelidir.</p>
          )}
        </div>
      )}

      <div className="flex justify-between">
        <button
          type="button"
          onClick={() => onBack(getValues())}
          className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
        >
          Geri
        </button>
        <button type="submit" className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800">
          İleri: Önizleme
        </button>
      </div>
    </form>
  );
}
