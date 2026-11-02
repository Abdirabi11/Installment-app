'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { createCustomerSchema, customerTypeSchema, type CreateCustomerInput } from '@alacak-takip/shared';
import { useMutation } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useForm, type Resolver } from 'react-hook-form';

import { AssignmentFields } from '../../_components/assignment-fields';

import { CommunicationFields } from '../_components/communication-fields';
import { CustomerSaveError } from '../_components/customer-conflict-alert';
import { MaskedPiiInput } from '../_components/masked-pii-input';

import { createCustomer } from '@/lib/customer-api';
import { blankToUndefined } from '@/lib/form-values';
import { newIdempotencyKey } from '@/lib/idempotency';
import { canCreateCustomer } from '@/lib/permissions';
import { useAuthStore } from '@/store/auth.store';

const CUSTOMER_TYPE_LABELS: Record<'INDIVIDUAL' | 'COMPANY', string> = {
  INDIVIDUAL: 'Bireysel',
  COMPANY: 'Kurumsal',
};

// Untouched optional fields (second phone, e-mail, passport) submit as "" —
// fold them to undefined so the shared schema treats them as not given
// rather than invalid (lib/form-values.ts). A blank required field (phone,
// address, the TCKN / Vergi No the customer type calls for) then fails the
// shared schema's required-field rule.
const resolver: Resolver<CreateCustomerInput> = (values, context, options) =>
  zodResolver(createCustomerSchema)(blankToUndefined(values) as CreateCustomerInput, context, options);

export default function NewCustomerPage() {
  const router = useRouter();
  const user = useAuthStore((s) => s.user);
  // constrainToScope (customer.service.ts) forces branchId/assignedUserId
  // for COLLECTION_AGENT/BRANCH_MANAGER regardless of what's submitted — the
  // field is locked here to match, rather than letting them edit a value
  // the server is going to overwrite anyway.
  const branchLocked = user?.role === 'COLLECTION_AGENT' || user?.role === 'BRANCH_MANAGER';

  const {
    register,
    handleSubmit,
    watch,
    setValue,
    formState: { errors },
  } = useForm<CreateCustomerInput>({
    resolver,
    defaultValues: {
      type: 'INDIVIDUAL',
      branchId: user?.branchId ?? '',
      preferredLanguage: 'TR',
      channelPreference: 'SMS',
      communicationConsent: false,
    },
  });

  // One key for this form: a double-click or retry creates one customer.
  const [idempotencyKey] = useState(newIdempotencyKey);

  const isCompany = watch('type') === 'COMPANY';

  const mutation = useMutation({
    mutationFn: (values: CreateCustomerInput) => createCustomer(values, idempotencyKey),
    onSuccess: (customer) => {
      router.push(`/customers/${customer.id}`);
    },
  });

  const onSubmit = handleSubmit((values) => {
    mutation.mutate(values);
  });

  // Not Muhasebe (CREATE_CUSTOMER): the API refuses it too.
  if (user && !canCreateCustomer(user.role)) {
    return <p className="text-sm text-slate-500">Yeni müşteri kaydı şube personeli veya Genel Yönetici tarafından yapılır.</p>;
  }

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-6">
      <h1 className="text-xl font-semibold text-slate-900">Yeni Müşteri</h1>

      <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4 rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="customerNo" className="block text-sm font-medium text-slate-700">
              Müşteri No
            </label>
            <input
              id="customerNo"
              className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 shadow-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500"
              {...register('customerNo')}
            />
            {errors.customerNo && <p className="mt-1 text-sm text-red-600">{errors.customerNo.message}</p>}
          </div>

          <div>
            <label htmlFor="type" className="block text-sm font-medium text-slate-700">
              Müşteri Türü
            </label>
            <select
              id="type"
              className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 shadow-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500"
              {...register('type')}
            >
              {customerTypeSchema.options.map((type) => (
                <option key={type} value={type}>
                  {CUSTOMER_TYPE_LABELS[type]}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div>
          <label htmlFor="fullName" className="block text-sm font-medium text-slate-700">
            Ad Soyad / Unvan
            <span className="text-red-600"> *</span>
          </label>
          <input
            id="fullName"
            aria-required
            className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 shadow-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500"
            {...register('fullName')}
          />
          {errors.fullName && <p className="mt-1 text-sm text-red-600">{errors.fullName.message}</p>}
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="phone" className="block text-sm font-medium text-slate-700">
              Telefon
              <span className="text-red-600"> *</span>
            </label>
            <input
              id="phone"
              type="tel"
              aria-required
              className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 shadow-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500"
              {...register('phone')}
            />
            {errors.phone && <p className="mt-1 text-sm text-red-600">{errors.phone.message}</p>}
          </div>
          <div>
            <label htmlFor="phoneAlt" className="block text-sm font-medium text-slate-700">
              İkinci Telefon
            </label>
            <input
              id="phoneAlt"
              type="tel"
              className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 shadow-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500"
              {...register('phoneAlt')}
            />
          </div>
        </div>

        <div>
          <label htmlFor="email" className="block text-sm font-medium text-slate-700">
            E-posta
          </label>
          <input
            id="email"
            type="email"
            className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 shadow-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500"
            {...register('email')}
          />
          {errors.email && <p className="mt-1 text-sm text-red-600">{errors.email.message}</p>}
        </div>

        <div>
          <label htmlFor="address" className="block text-sm font-medium text-slate-700">
            Adres
            <span className="text-red-600"> *</span>
          </label>
          <textarea
            id="address"
            rows={2}
            aria-required
            className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 shadow-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500"
            {...register('address')}
          />
          {errors.address && <p className="mt-1 text-sm text-red-600">{errors.address.message}</p>}
        </div>

        <AssignmentFields
          branch={register('branchId')}
          assignee={register('assignedUserId', { setValueAs: (v: string) => (v === '' ? undefined : v) })}
          selectedBranchId={watch('branchId') ?? ''}
          onBranchChanged={() => setValue('assignedUserId', undefined)}
          lockedBranchId={branchLocked ? user?.branchId : undefined}
          allowUnassigned
          branchError={errors.branchId?.message}
          assigneeError={errors.assignedUserId?.message}
        />

        <fieldset className="grid grid-cols-1 gap-4 rounded-md border border-slate-200 p-4 sm:grid-cols-3">
          <legend className="px-1 text-sm font-medium text-slate-700">Kimlik Bilgileri (Şifreli Saklanır)</legend>
          <MaskedPiiInput
            label="TCKN"
            placeholder="11 haneli TCKN"
            maxLength={11}
            required={!isCompany}
            registration={register('nationalId')}
            error={errors.nationalId?.message}
          />
          <MaskedPiiInput
            label="Pasaport No"
            placeholder="Pasaport numarası"
            maxLength={20}
            registration={register('passportNo')}
            error={errors.passportNo?.message}
          />
          <MaskedPiiInput
            label="Vergi No"
            placeholder="10 veya 11 haneli VKN"
            maxLength={11}
            required={isCompany}
            registration={register('taxNo')}
            error={errors.taxNo?.message}
          />
        </fieldset>

        <CommunicationFields
          language={register('preferredLanguage')}
          channel={register('channelPreference')}
          consent={register('communicationConsent')}
        />

        <div>
          <label htmlFor="notes" className="block text-sm font-medium text-slate-700">
            Notlar
          </label>
          <textarea
            id="notes"
            rows={3}
            className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 shadow-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500"
            {...register('notes')}
          />
        </div>

        {mutation.isError && <CustomerSaveError error={mutation.error} />}

        <div className="flex justify-end gap-3">
          <button
            type="button"
            onClick={() => router.back()}
            className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Vazgeç
          </button>
          <button
            type="submit"
            disabled={mutation.isPending}
            className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {mutation.isPending ? 'Kaydediliyor…' : 'Kaydet'}
          </button>
        </div>
      </form>
    </div>
  );
}
