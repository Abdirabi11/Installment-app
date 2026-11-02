'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import {
  CUSTOMER_REQUIRED_FIELD_MESSAGES,
  customerTypeSchema,
  missingCustomerFields,
  updateCustomerSchema,
  type UpdateCustomerInput,
} from '@alacak-takip/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams, useRouter } from 'next/navigation';
import { useForm, type FieldErrors, type Resolver } from 'react-hook-form';

import { AssignmentFields } from '../../../_components/assignment-fields';
import { CommunicationFields } from '../../_components/communication-fields';
import { CustomerSaveError } from '../../_components/customer-conflict-alert';
import { MaskedPiiInput } from '../../_components/masked-pii-input';
import { getCustomer, updateCustomer } from '@/lib/customer-api';
import { getApiErrorMessage } from '@/lib/errors';
import { blankToUndefined } from '@/lib/form-values';
import { useIdempotencyKey } from '@/lib/idempotency';
import { canEditCustomerIdentity, canReassignCustomer } from '@/lib/permissions';
import { useAuthStore } from '@/store/auth.store';

const CUSTOMER_TYPE_LABELS: Record<'INDIVIDUAL' | 'COMPANY', string> = {
  INDIVIDUAL: 'Bireysel',
  COMPANY: 'Kurumsal',
};

type RequiredFieldsBaseline = {
  type: 'INDIVIDUAL' | 'COMPANY';
  hasNationalId: boolean;
  hasTaxNo: boolean;
};

// updateCustomerSchema's fields are all optional (a PATCH — an omitted
// field leaves the column untouched): blanks fold to undefined, so "I didn't
// change this" round-trips through the shared schema (lib/form-values.ts).
// Then the record the save would leave behind must be complete — the same
// shared rule the server applies (missingCustomerFields). Name, phone and
// address are shown pre-filled, so a blank one means it was cleared, not left alone;
// the identity numbers are never shown, so a blank one falls back to
// whether the customer already has it.
const makeResolver =
  (baseline: RequiredFieldsBaseline): Resolver<UpdateCustomerInput> =>
  async (values, context, options) => {
    const result = await zodResolver(updateCustomerSchema)(blankToUndefined(values) as UpdateCustomerInput, context, options);
    if (Object.keys(result.errors).length > 0) return result;
    const missing = missingCustomerFields({
      type: values.type ?? baseline.type,
      fullName: values.fullName,
      phone: values.phone,
      address: values.address,
      hasNationalId: (values.nationalId ?? '') !== '' || baseline.hasNationalId,
      hasTaxNo: (values.taxNo ?? '') !== '' || baseline.hasTaxNo,
    });
    if (missing.length === 0) return result;
    const errors: FieldErrors<UpdateCustomerInput> = {};
    for (const field of missing) {
      errors[field] = { type: 'required', message: CUSTOMER_REQUIRED_FIELD_MESSAGES[field] };
    }
    return { values: {}, errors };
  };

export default function EditCustomerPage() {
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const queryClient = useQueryClient();

  const customerQuery = useQuery({
    queryKey: ['customer', params.id],
    queryFn: () => getCustomer(params.id),
  });

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-6">
      <h1 className="text-xl font-semibold text-slate-900">Müşteriyi Düzenle</h1>

      {customerQuery.isPending && <p className="text-sm text-slate-500">Yükleniyor…</p>}
      {customerQuery.isError && (
        <p role="alert" className="text-sm text-red-600">
          {getApiErrorMessage(customerQuery.error, 'Müşteri yüklenemedi.')}
        </p>
      )}

      {customerQuery.isSuccess && (
        <EditCustomerForm
          customerId={params.id}
          initial={customerQuery.data}
          onSaved={() => {
            void queryClient.invalidateQueries({ queryKey: ['customer', params.id] });
            router.push(`/customers/${params.id}`);
          }}
        />
      )}
    </div>
  );
}

type EditCustomerFormProps = {
  customerId: string;
  initial: {
    type: 'INDIVIDUAL' | 'COMPANY';
    fullName: string;
    phone: string;
    phoneAlt: string | null;
    email: string | null;
    address: string | null;
    hasNationalId: boolean;
    hasTaxNo: boolean;
    branchId: string;
    assignedUserId: string | null;
    notes: string | null;
    preferredLanguage: 'TR' | 'EN';
    communicationConsent: boolean;
    channelPreference: 'SMS' | 'EMAIL';
  };
  onSaved: () => void;
};

function EditCustomerForm({ customerId, initial, onSaved }: EditCustomerFormProps) {
  const user = useAuthStore((st) => st.user);
  // Agents and branch managers keep a customer in their own branch
  // (constrainToScope forces it server-side anyway).
  const branchLocked = user?.role === 'COLLECTION_AGENT' || user?.role === 'BRANCH_MANAGER';
  // Identity fields (type, name, TCKN, passport, tax number) change only by
  // ACCOUNTING / GENERAL_MANAGER (EDIT_CUSTOMER_IDENTITY); branch staff edit
  // contact details. The name stays in the form read-only — sent unchanged,
  // which the server does not count as a change.
  const mayEditIdentity = canEditCustomerIdentity(user?.role);
  // Home branch and Sorumlu Personel (REASSIGN_CUSTOMER): branch staff and
  // the GENERAL_MANAGER, not Muhasebe — shown read-only to it.
  const mayReassign = canReassignCustomer(user?.role);
  const {
    register,
    handleSubmit,
    watch,
    setValue,
    formState: { errors },
  } = useForm<UpdateCustomerInput>({
    resolver: makeResolver(initial),
    defaultValues: {
      type: initial.type,
      fullName: initial.fullName,
      phone: initial.phone,
      phoneAlt: initial.phoneAlt ?? '',
      email: initial.email ?? '',
      address: initial.address ?? '',
      branchId: initial.branchId,
      assignedUserId: initial.assignedUserId ?? '',
      notes: initial.notes ?? '',
      preferredLanguage: initial.preferredLanguage,
      communicationConsent: initial.communicationConsent,
      channelPreference: initial.channelPreference,
    },
  });

  const isCompany = watch('type') === 'COMPANY';

  // New key after each successful save: the next edit is a new action.
  const { key: idempotencyKey, renew: renewIdempotencyKey } = useIdempotencyKey();

  const mutation = useMutation({
    mutationFn: (values: UpdateCustomerInput) => updateCustomer(customerId, values, idempotencyKey),
    onSuccess: () => {
      renewIdempotencyKey();
      onSaved();
    },
  });

  const onSubmit = handleSubmit((values) => {
    mutation.mutate(values);
  });

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4 rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="type" className="block text-sm font-medium text-slate-700">
            Müşteri Türü
          </label>
          <select
            id="type"
            disabled={!mayEditIdentity}
            className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 shadow-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500 disabled:bg-slate-100 disabled:text-slate-500"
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
          readOnly={!mayEditIdentity}
          className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 shadow-sm read-only:bg-slate-100 read-only:text-slate-500 focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500"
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
          {errors.phoneAlt && <p className="mt-1 text-sm text-red-600">{errors.phoneAlt.message}</p>}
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
        lockedBranchId={branchLocked || !mayReassign ? initial.branchId : undefined}
        readOnly={!mayReassign}
        currentAssigneeId={initial.assignedUserId}
        allowUnassigned={false}
        branchError={errors.branchId?.message}
        assigneeError={errors.assignedUserId?.message}
      />

      {mayEditIdentity ? (
        <fieldset className="grid grid-cols-1 gap-4 rounded-md border border-slate-200 p-4 sm:grid-cols-3">
          <legend className="px-1 text-sm font-medium text-slate-700">Kimlik Bilgileri</legend>
          <p className="col-span-full -mt-1 text-xs text-slate-500">
            Mevcut değerler güvenlik nedeniyle gösterilmez. Değiştirmek istemediğiniz alanları boş bırakın.
            {!isCompany && !initial.hasNationalId && ' Bu müşterinin TCKN bilgisi eksik; kaydetmek için girin.'}
            {isCompany && !initial.hasTaxNo && ' Bu müşterinin Vergi No bilgisi eksik; kaydetmek için girin.'}
          </p>
          <MaskedPiiInput
            label="TCKN"
            placeholder={initial.hasNationalId ? 'Değiştirmek için girin' : '11 haneli TCKN'}
            maxLength={11}
            required={!isCompany && !initial.hasNationalId}
            registration={register('nationalId')}
            error={errors.nationalId?.message}
          />
          <MaskedPiiInput
            label="Pasaport No"
            placeholder="Değiştirmek için girin"
            maxLength={20}
            registration={register('passportNo')}
            error={errors.passportNo?.message}
          />
          <MaskedPiiInput
            label="Vergi No"
            placeholder={initial.hasTaxNo ? 'Değiştirmek için girin' : '10 veya 11 haneli VKN'}
            maxLength={11}
            required={isCompany && !initial.hasTaxNo}
            registration={register('taxNo')}
            error={errors.taxNo?.message}
          />
        </fieldset>
      ) : (
        <div className="rounded-md border border-slate-200 bg-slate-50 p-4 text-sm text-slate-600">
          <p className="font-medium text-slate-700">Kimlik Bilgileri</p>
          <p className="mt-1">
            Müşteri türü, ad soyad, TCKN, pasaport ve vergi numarası yalnızca muhasebe veya genel müdür tarafından değiştirilebilir.
            {!isCompany && !initial.hasNationalId && ' Bu müşterinin TCKN bilgisi eksik; kayıt tamamlanana kadar muhasebeye iletin.'}
            {isCompany && !initial.hasTaxNo && ' Bu müşterinin Vergi No bilgisi eksik; kayıt tamamlanana kadar muhasebeye iletin.'}
          </p>
          {(errors.nationalId ?? errors.taxNo) && (
            <p role="alert" className="mt-1 text-red-600">
              Kaydedilemedi: {(errors.nationalId ?? errors.taxNo)?.message}. Kimlik bilgisini muhasebe veya genel müdür tamamlamalıdır.
            </p>
          )}
        </div>
      )}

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
          type="submit"
          disabled={mutation.isPending}
          className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {mutation.isPending ? 'Kaydediliyor…' : 'Kaydet'}
        </button>
      </div>
    </form>
  );
}
