'use client';

import type { CustomerConflictDetails, CustomerConflictField } from '@alacak-takip/shared';
import { isAxiosError } from 'axios';
import Link from 'next/link';

import { getApiErrorCode, getApiErrorMessage } from '@/lib/errors';

const FIELD_LABELS: Record<CustomerConflictField, string> = {
  nationalId: 'T.C. Kimlik No',
  taxNo: 'Vergi No',
  phone: 'telefon numarası',
};

const conflictDetails = (error: unknown): CustomerConflictDetails | null => {
  if (getApiErrorCode(error) !== 'CUSTOMER_ALREADY_EXISTS' || !isAxiosError(error)) return null;
  const details: unknown = (error.response?.data as { error?: { details?: unknown } } | undefined)?.error?.details;
  if (typeof details !== 'object' || details === null) return null;
  const d = details as Record<string, unknown>;
  if (typeof d['customerNo'] !== 'string' || typeof d['field'] !== 'string' || !(d['field'] in FIELD_LABELS)) return null;
  return {
    field: d['field'] as CustomerConflictField,
    customerNo: d['customerNo'],
    homeBranchName: typeof d['homeBranchName'] === 'string' ? d['homeBranchName'] : '',
    customerId: typeof d['customerId'] === 'string' ? d['customerId'] : null,
  };
};

// §13.1: a person is registered once. When the TCKN / VKN / phone already
// belongs to a customer, say where — and either link to the profile (the
// caller can already open it) or tell them to ask ACCOUNTING / GM for
// branch access instead of registering a second one.
export function CustomerSaveError({ error }: { error: unknown }) {
  const conflict = conflictDetails(error);
  if (!conflict) {
    return (
      <p role="alert" className="text-sm text-red-600">
        {getApiErrorMessage(error)}
      </p>
    );
  }
  return (
    <div role="alert" className="rounded-md border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
      <p className="font-medium">
        Bu {FIELD_LABELS[conflict.field]} zaten kayıtlı bir müşteriye ait — Müşteri No: {conflict.customerNo}
        {conflict.homeBranchName ? `, ana şube: ${conflict.homeBranchName}` : ''}.
      </p>
      {conflict.customerId ? (
        <p className="mt-1">
          Yeni kayıt açmak yerine{' '}
          <Link href={`/customers/${conflict.customerId}`} className="font-medium underline">
            mevcut müşteri kartını açın
          </Link>
          .
        </p>
      ) : (
        <p className="mt-1">
          Aynı kişi için ikinci bir kayıt açılamaz. Bu hastaya şubenizde dosya açabilmek için Muhasebe veya Genel Müdür’den, müşteri
          numarasını belirterek şube erişimi isteyin.
        </p>
      )}
    </div>
  );
}
