'use client';

import { paymentMethodSchema, type PaymentMethodInput } from '@alacak-takip/shared';
import { generateSchedule, type CustomLineInput } from '@alacak-takip/domain';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';

import type { FileStepValues } from './step-file-details';
import type { PlanStepValues } from './step-plan-config';
import { createFile, type CreateFileRequest } from '@/lib/file-api';
import type { ReceivableFileItem } from '@/lib/file-types';
import { getApiErrorMessage } from '@/lib/errors';
import { newIdempotencyKey } from '@/lib/idempotency';
import { dateInputToLocalDate, formatLocalDate } from '@/lib/local-date';
import { formatMinorUnits } from '@/lib/money-format';
import { parseMajorAmountToMinorUnits } from '@/lib/money-input';
import { activatePlan, createPlan } from '@/lib/plan-api';
import type { CreatePlanRequest, Plan } from '@/lib/plan-types';

const PAYMENT_METHOD_LABELS: Record<PaymentMethodInput, string> = {
  CASH: 'Nakit',
  TRANSFER: 'Havale',
  EFT: 'EFT',
  CREDIT_CARD: 'Kredi Kartı',
  CHEQUE: 'Çek',
  PROMISSORY_NOTE: 'Senet',
  OTHER: 'Diğer',
};

type StepPreviewProps = {
  customerId: string;
  fileValues: FileStepValues;
  planValues: PlanStepValues;
  onBack: () => void;
};

export function StepPreview({ customerId, fileValues, planValues, onBack }: StepPreviewProps) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [downPaymentMethod, setDownPaymentMethod] = useState<PaymentMethodInput | ''>('');

  // Retrying after a failed activation (e.g. DOWN_PAYMENT_METHOD_REQUIRED)
  // must not re-POST /files and /files/:fileId/plans again — those are real
  // mutations, not a stateless preview. Once created, their ids are reused.
  const [createdFile, setCreatedFile] = useState<ReceivableFileItem | null>(null);
  const [createdPlan, setCreatedPlan] = useState<Plan | null>(null);

  const totalAmount = parseMajorAmountToMinorUnits(fileValues.totalAmount) ?? 0n;
  const downPayment = parseMajorAmountToMinorUnits(fileValues.downPayment) ?? 0n;

  // The exact same pure function plan.service.ts calls server-side
  // (packages/api/src/services/plan.service.ts) — this preview cannot drift
  // from what POST /files/:fileId/plans will actually persist.
  const scheduleResult = useMemo(() => {
    const customLines: CustomLineInput[] = planValues.customLines.map((line) => ({
      dueDate: dateInputToLocalDate(line.dueDate),
      amount: parseMajorAmountToMinorUnits(line.amount) ?? 0n,
    }));

    return generateSchedule({
      totalAmount,
      downPayment,
      planType: planValues.planType,
      count: planValues.count,
      intervalType: planValues.intervalType,
      firstDueDate: dateInputToLocalDate(planValues.firstDueDate),
      ...(planValues.fixedDueDay ? { fixedDueDay: Number(planValues.fixedDueDay) } : {}),
      ...(customLines.length > 0 ? { customLines } : {}),
    });
  }, [totalAmount, downPayment, planValues]);

  const installmentTotal = scheduleResult.ok ? scheduleResult.value.reduce((sum, line) => sum + line.amount, 0n) : 0n;
  const inv1Satisfied = scheduleResult.ok && downPayment + installmentTotal === totalAmount;
  const needsDownPaymentMethod = downPayment > 0n;

  // One key per wizard step for this wizard's lifetime (INV-13): retrying
  // "Activate" after a network failure re-sends each step with the same key,
  // so the server replays rather than creating a second file or plan.
  const [idempotencyKeys] = useState(() => ({ file: newIdempotencyKey(), plan: newIdempotencyKey(), activate: newIdempotencyKey() }));

  const activationMutation = useMutation({
    mutationFn: async () => {
      let file = createdFile;
      if (!file) {
        const request: CreateFileRequest = {
          customerId,
          branchId: fileValues.branchId,
          type: fileValues.type,
          currency: fileValues.currency,
          totalAmount: totalAmount.toString(),
          downPayment: downPayment.toString(),
          ...(fileValues.description ? { description: fileValues.description } : {}),
          ...(fileValues.assignedUserId ? { assignedUserId: fileValues.assignedUserId } : {}),
        };
        file = await createFile(request, idempotencyKeys.file);
        setCreatedFile(file);
      }

      let plan = createdPlan;
      if (!plan) {
        const customLines =
          planValues.customLines.length > 0
            ? planValues.customLines.map((line) => ({
                dueDate: dateInputToLocalDate(line.dueDate),
                amount: (parseMajorAmountToMinorUnits(line.amount) ?? 0n).toString(),
              }))
            : undefined;
        const request: CreatePlanRequest = {
          planType: planValues.planType,
          count: planValues.count,
          intervalType: planValues.intervalType,
          firstDueDate: dateInputToLocalDate(planValues.firstDueDate),
          ...(planValues.fixedDueDay ? { fixedDueDay: Number(planValues.fixedDueDay) } : {}),
          ...(customLines ? { customLines } : {}),
        };
        plan = await createPlan(file.id, request, idempotencyKeys.plan);
        setCreatedPlan(plan);
      }

      return activatePlan(
        file.id,
        plan.id,
        {
          ...(downPaymentMethod ? { downPaymentMethod } : {}),
        },
        idempotencyKeys.activate,
      );
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['files', { customerId }] });
      router.push(`/customers/${customerId}?tab=files`);
    },
  });

  const canActivate = inv1Satisfied && (!needsDownPaymentMethod || downPaymentMethod !== '') && !activationMutation.isPending;

  return (
    <div className="flex flex-col gap-4">
      {!scheduleResult.ok && (
        <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          Plan oluşturulamadı: {scheduleResult.error.message}
        </p>
      )}

      {scheduleResult.ok && (
        <div className="overflow-hidden rounded-lg border border-slate-200">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-2">#</th>
                <th className="px-4 py-2">Vade Tarihi</th>
                <th className="px-4 py-2">Tutar</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {scheduleResult.value.map((line) => (
                <tr key={line.seq}>
                  <td className="px-4 py-2 text-slate-500">{line.seq}</td>
                  <td className="px-4 py-2 text-slate-700">{formatLocalDate(line.dueDate)}</td>
                  <td className="px-4 py-2 text-slate-900">{formatMinorUnits(line.amount.toString(), fileValues.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* INV-1: downPayment + Σ installments === totalAmount, exact integer equality (§4.1) */}
      <div
        className={`rounded-lg border p-4 text-sm ${
          inv1Satisfied ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-amber-200 bg-amber-50 text-amber-800'
        }`}
      >
        <p className="font-medium">{inv1Satisfied ? '✓ INV-1 sağlanıyor' : '✗ INV-1 sağlanmıyor'}</p>
        <p className="mt-1 font-mono text-xs">
          {formatMinorUnits(downPayment.toString(), fileValues.currency)} (peşinat) + {formatMinorUnits(installmentTotal.toString(), fileValues.currency)} (taksitler) ={' '}
          {formatMinorUnits((downPayment + installmentTotal).toString(), fileValues.currency)}
          {' — Toplam Tutar: '}
          {formatMinorUnits(totalAmount.toString(), fileValues.currency)}
        </p>
      </div>

      {needsDownPaymentMethod && (
        <div>
          <label htmlFor="downPaymentMethod" className="block text-sm font-medium text-slate-700">
            Peşinat Ödeme Yöntemi
          </label>
          <select
            id="downPaymentMethod"
            value={downPaymentMethod}
            onChange={(e) => setDownPaymentMethod(e.target.value as PaymentMethodInput | '')}
            className="mt-1 block w-full max-w-xs rounded-md border border-slate-300 px-3 py-2 shadow-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500"
          >
            <option value="">Seçin…</option>
            {paymentMethodSchema.options.map((method) => (
              <option key={method} value={method}>
                {PAYMENT_METHOD_LABELS[method]}
              </option>
            ))}
          </select>
        </div>
      )}

      {activationMutation.isError && (
        <p role="alert" className="text-sm text-red-600">
          {getApiErrorMessage(activationMutation.error)}
        </p>
      )}

      <div className="flex justify-between">
        <button
          type="button"
          onClick={onBack}
          className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
        >
          Geri
        </button>
        <button
          type="button"
          onClick={() => activationMutation.mutate()}
          disabled={!canActivate}
          className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {activationMutation.isPending ? 'Aktifleştiriliyor…' : 'Aktifleştir'}
        </button>
      </div>
    </div>
  );
}
