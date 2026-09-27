'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { customerTypeSchema, updateCustomerSchema, type UpdateCustomerInput } from '@alacak-takip/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams, useRouter } from 'next/navigation';
import { useForm, type Resolver } from 'react-hook-form';

import { CommunicationFields } from '../../_components/communication-fields';
import { MaskedPiiInput } from '../../_components/masked-pii-input';
import { getCustomer, updateCustomer } from '@/lib/customer-api';
import { getApiErrorMessage } from '@/lib/errors';
import { useIdempotencyKey } from '@/lib/idempotency';

const CUSTOMER_TYPE_LABELS: Record<'INDIVIDUAL' | 'COMPANY', string> = {
  INDIVIDUAL: 'Bireysel',
  COMPANY: 'Kurumsal',
};

// updateCustomerSchema's fields are all optional (a PATCH — an omitted
// field leaves the column untouched), but a plain HTML form always submits
// "" for an untouched optional text input, not "missing". Left as-is, ""
// would fail e.g. phoneAlt's min(5) even though the user never touched it.
// This wraps zodResolver to fold '' back to undefined first, so "I didn't
// change this" round-trips correctly through the exact same shared schema
// rather than requiring a second, form-only copy of its rules.
const blankToUndefined = (values: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v === '' ? undefined : v]));

const resolver: Resolver<UpdateCustomerInput> = (values, context, options) =>
  zodResolver(updateCustomerSchema)(blankToUndefined(values) as UpdateCustomerInput, context, options);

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
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<UpdateCustomerInput>({
    resolver,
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
        <div>
          <label htmlFor="branchId" className="block text-sm font-medium text-slate-700">
            Şube (ID)
          </label>
          <input
            id="branchId"
            className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 shadow-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500"
            {...register('branchId')}
          />
          {errors.branchId && <p className="mt-1 text-sm text-red-600">{errors.branchId.message}</p>}
        </div>
      </div>

      <div>
        <label htmlFor="fullName" className="block text-sm font-medium text-slate-700">
          Ad Soyad / Unvan
        </label>
        <input
          id="fullName"
          className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 shadow-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500"
          {...register('fullName')}
        />
        {errors.fullName && <p className="mt-1 text-sm text-red-600">{errors.fullName.message}</p>}
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="phone" className="block text-sm font-medium text-slate-700">
            Telefon
          </label>
          <input
            id="phone"
            type="tel"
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
        </label>
        <textarea
          id="address"
          rows={2}
          className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 shadow-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500"
          {...register('address')}
        />
      </div>

      <div>
        <label htmlFor="assignedUserId" className="block text-sm font-medium text-slate-700">
          Sorumlu Personel (ID)
        </label>
        <input
          id="assignedUserId"
          className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 shadow-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500"
          {...register('assignedUserId')}
        />
      </div>

      <fieldset className="grid grid-cols-1 gap-4 rounded-md border border-slate-200 p-4 sm:grid-cols-3">
        <legend className="px-1 text-sm font-medium text-slate-700">Kimlik Bilgileri</legend>
        <p className="col-span-full -mt-1 text-xs text-slate-500">
          Mevcut değerler güvenlik nedeniyle gösterilmez. Değiştirmek istemediğiniz alanları boş bırakın.
        </p>
        <MaskedPiiInput
          label="TCKN"
          placeholder="Değiştirmek için girin"
          maxLength={11}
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
          placeholder="Değiştirmek için girin"
          maxLength={11}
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

      {mutation.isError && (
        <p role="alert" className="text-sm text-red-600">
          {getApiErrorMessage(mutation.error)}
        </p>
      )}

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
