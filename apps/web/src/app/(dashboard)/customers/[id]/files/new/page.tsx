'use client';

import { istanbulIsoDay } from '@alacak-takip/shared';
import { useQuery } from '@tanstack/react-query';
import { useParams } from 'next/navigation';
import { useState } from 'react';

import { StepFileDetails, type FileStepValues } from './_components/step-file-details';
import { StepPlanConfig, type PlanStepValues } from './_components/step-plan-config';
import { StepPreview } from './_components/step-preview';
import { getCustomer } from '@/lib/customer-api';
import { getApiErrorMessage } from '@/lib/errors';
import { canCreateFile } from '@/lib/permissions';
import { useAuthStore } from '@/store/auth.store';

type WizardStep = 'FILE' | 'PLAN' | 'PREVIEW';

const todayInputValue = (): string => istanbulIsoDay(new Date());

const STEP_LABELS: Record<WizardStep, string> = {
  FILE: 'Dosya Bilgileri',
  PLAN: 'Plan Yapılandırması',
  PREVIEW: 'Önizleme ve Aktivasyon',
};

export default function NewReceivableFilePage() {
  const params = useParams<{ id: string }>();
  const user = useAuthStore((s) => s.user);
  const branchLocked = user?.role === 'COLLECTION_AGENT' || user?.role === 'BRANCH_MANAGER';

  const customerQuery = useQuery({
    queryKey: ['customer', params.id],
    queryFn: () => getCustomer(params.id),
  });

  const [step, setStep] = useState<WizardStep>('FILE');
  const [fileValues, setFileValues] = useState<FileStepValues | null>(null);
  const [planValues, setPlanValues] = useState<PlanStepValues | null>(null);

  // Not Muhasebe (CREATE_FILE / MANAGE_PLAN): the API refuses it too.
  if (user && !canCreateFile(user.role)) {
    return <p className="text-sm text-slate-500">Yeni alacak dosyası ve ilk plan şube personeli veya Genel Yönetici tarafından oluşturulur.</p>;
  }
  if (customerQuery.isPending) {
    return <p className="text-sm text-slate-500">Yükleniyor…</p>;
  }
  if (customerQuery.isError) {
    return (
      <p role="alert" className="text-sm text-red-600">
        {getApiErrorMessage(customerQuery.error, 'Müşteri yüklenemedi.')}
      </p>
    );
  }

  const customer = customerQuery.data;

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6">
      <div>
        <h1 className="text-xl font-semibold text-slate-900">Yeni Alacak Dosyası</h1>
        <p className="text-sm text-slate-500">{customer.fullName} için</p>
      </div>

      <ol className="flex gap-4 text-sm">
        {(['FILE', 'PLAN', 'PREVIEW'] as WizardStep[]).map((s, i) => (
          <li key={s} className={`flex items-center gap-2 ${step === s ? 'font-semibold text-slate-900' : 'text-slate-400'}`}>
            <span
              className={`flex h-6 w-6 items-center justify-center rounded-full text-xs ${
                step === s ? 'bg-slate-900 text-white' : 'bg-slate-200 text-slate-500'
              }`}
            >
              {i + 1}
            </span>
            {STEP_LABELS[s]}
          </li>
        ))}
      </ol>

      <div className="rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
        {step === 'FILE' && (
          <StepFileDetails
            defaultValues={
              fileValues ?? {
                type: 'TEDAVI',
                description: '',
                currency: 'TRY',
                totalAmount: '',
                downPayment: '0',
                branchId: user?.branchId ?? customer.branchId,
                assignedUserId: '',
              }
            }
            branchLocked={branchLocked}
            onNext={(values) => {
              setFileValues(values);
              setStep('PLAN');
            }}
          />
        )}

        {step === 'PLAN' && (
          <StepPlanConfig
            defaultValues={
              planValues ?? {
                planType: 'EQUAL',
                count: 1,
                intervalType: 'MONTHLY',
                firstDueDate: todayInputValue(),
                fixedDueDay: '',
                customLines: [],
              }
            }
            onBack={(values) => {
              setPlanValues(values);
              setStep('FILE');
            }}
            onNext={(values) => {
              setPlanValues(values);
              setStep('PREVIEW');
            }}
          />
        )}

        {step === 'PREVIEW' && fileValues && planValues && (
          <StepPreview
            customerId={customer.id}
            fileValues={fileValues}
            planValues={planValues}
            onBack={() => setStep('PLAN')}
          />
        )}
      </div>
    </div>
  );
}
