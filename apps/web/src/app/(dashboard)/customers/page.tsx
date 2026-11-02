'use client';

import type { RiskLevelInput } from '@alacak-takip/shared';
import { AGING_BUCKET_LABELS, RECEIVABLE_TYPE_LABELS, riskLevelSchema } from '@alacak-takip/shared';
import { useQuery } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState, type FormEvent } from 'react';

import { DateRangeError, ListFilterFields } from '../_components/filters/list-filter-fields';
import { Pagination } from '../_components/pagination';
import { searchCustomers } from '@/lib/customer-api';
import type { CustomerSearchParams } from '@/lib/customer-types';
import { getApiErrorMessage } from '@/lib/errors';
import { useListFilters } from '@/lib/list-filters';
import { canCreateCustomer } from '@/lib/permissions';
import { useAuthStore } from '@/store/auth.store';

const RISK_LEVEL_LABELS: Record<RiskLevelInput, string> = {
  LOW: 'Düşük',
  MEDIUM: 'Orta',
  HIGH: 'Yüksek',
  VERY_HIGH: 'Çok Yüksek',
};

// searchCustomerSchema (packages/shared) treats these as four separate,
// mutually exclusive lookups — nationalId/passportNo/taxNo are exact
// blind-index matches (§6.2: computeBlindIndex over the *whole* value), not
// a fuzzy substring search the way `q` (name/phone/customerNo) is. A mode
// selector keeps that distinction explicit instead of one field that
// silently guesses which kind of value was typed.
type SearchMode = 'q' | 'nationalId' | 'passportNo' | 'taxNo';

const SEARCH_MODE_CONFIG: Record<SearchMode, { label: string; placeholder: string; maxLength: number; inputMode: 'text' | 'numeric' }> = {
  q: { label: 'Ad / Telefon / Hasta No / Dosya No', placeholder: 'Ara…', maxLength: 255, inputMode: 'text' },
  nationalId: { label: 'T.C. Kimlik No', placeholder: '11 haneli TCKN', maxLength: 11, inputMode: 'numeric' },
  passportNo: { label: 'Pasaport No', placeholder: 'Pasaport numarası', maxLength: 20, inputMode: 'text' },
  taxNo: { label: 'Vergi No', placeholder: '10 veya 11 haneli VKN', maxLength: 11, inputMode: 'numeric' },
};

export default function CustomersPage() {
  const role = useAuthStore((s) => s.user?.role);
  const [searchMode, setSearchMode] = useState<SearchMode>('q');
  const [searchValue, setSearchValue] = useState('');
  const [submittedValue, setSubmittedValue] = useState('');
  const [riskLevel, setRiskLevel] = useState<RiskLevelInput | ''>('');
  const [page, setPage] = useState(1);
  const pageSize = 20;
  const { filters, setFilters, rangeInvalid } = useListFilters(() => setPage(1));
  // §30: the aging report's "Müşterileri Gör" lands here with ?agingBucket=…&type=…
  const searchParams = useSearchParams();
  const router = useRouter();
  const agingBucket = searchParams.get('agingBucket') ?? '';
  const typeParam = searchParams.get('type');
  const type = typeParam === 'TEDAVI' || typeParam === 'ORTODONTI' ? typeParam : undefined;
  const clearDrilldown = (): void => {
    const next = new URLSearchParams(searchParams.toString());
    next.delete('agingBucket');
    next.delete('type');
    router.replace(next.size > 0 ? `?${next.toString()}` : '?', { scroll: false });
    setPage(1);
  };

  const params: CustomerSearchParams = {
    ...filters,
    ...(submittedValue ? { [searchMode]: submittedValue } : {}),
    ...(riskLevel ? { riskLevel } : {}),
    ...(agingBucket ? { agingBucket } : {}),
    ...(type ? { type } : {}),
    page,
    pageSize,
  };

  const query = useQuery({
    queryKey: ['customers', params],
    queryFn: () => searchCustomers(params),
    enabled: !rangeInvalid,
  });

  const isForbidden = isAxiosError(query.error) && query.error.response?.status === 403;

  const handleSearch = (e: FormEvent): void => {
    e.preventDefault();
    setPage(1);
    setSubmittedValue(searchValue.trim());
  };

  const modeConfig = SEARCH_MODE_CONFIG[searchMode];

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold text-slate-900">Müşteriler / Borçlular</h1>
        {(agingBucket || type) && (
          <p className="mt-2 inline-flex items-center gap-2 rounded-full bg-blue-50 px-3 py-1 text-xs text-blue-900">
            {agingBucket && <>Yaşlandırma: {AGING_BUCKET_LABELS[agingBucket] ?? agingBucket}</>}
            {type && <> · {RECEIVABLE_TYPE_LABELS[type]}</>}
            <button type="button" onClick={clearDrilldown} aria-label="Filtreyi kaldır" className="font-semibold hover:text-blue-700">
              ×
            </button>
          </p>
        )}
        {canCreateCustomer(role) && (
          <Link
            href="/customers/new"
            className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
          >
            Yeni Müşteri
          </Link>
        )}
      </div>

      <form onSubmit={handleSearch} className="flex flex-wrap items-end gap-4 rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-slate-600">Arama Türü</span>
          <select
            value={searchMode}
            onChange={(e) => {
              setSearchMode(e.target.value as SearchMode);
              setSearchValue('');
            }}
            className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
          >
            {(Object.keys(SEARCH_MODE_CONFIG) as SearchMode[]).map((mode) => (
              <option key={mode} value={mode}>
                {SEARCH_MODE_CONFIG[mode].label}
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1 text-sm">
          <span className="text-slate-600">{modeConfig.label}</span>
          <input
            type="text"
            inputMode={modeConfig.inputMode}
            maxLength={modeConfig.maxLength}
            placeholder={modeConfig.placeholder}
            value={searchValue}
            onChange={(e) => setSearchValue(e.target.value)}
            className="w-64 rounded-md border border-slate-300 px-2 py-1.5 text-sm"
          />
        </label>

        <label className="flex flex-col gap-1 text-sm">
          <span className="text-slate-600">Risk Seviyesi</span>
          <select
            value={riskLevel}
            onChange={(e) => {
              setRiskLevel(e.target.value as RiskLevelInput | '');
              setPage(1);
            }}
            className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
          >
            <option value="">Tümü</option>
            {riskLevelSchema.options.map((level) => (
              <option key={level} value={level}>
                {RISK_LEVEL_LABELS[level]}
              </option>
            ))}
          </select>
        </label>

        <ListFilterFields idPrefix="customers" filters={filters} onChange={setFilters} dateLabel="Kayıt tarihi" />

        <button type="submit" className="rounded-md bg-slate-900 px-4 py-1.5 text-sm font-medium text-white hover:bg-slate-800">
          Ara
        </button>
      </form>
      {rangeInvalid && <DateRangeError />}

      {!rangeInvalid && query.isPending && <p className="text-sm text-slate-500">Yükleniyor…</p>}

      {query.isError && isForbidden && (
        <p className="text-sm text-slate-500">Bu rol için müşteri verisine erişim bulunmuyor.</p>
      )}

      {query.isError && !isForbidden && (
        <p role="alert" className="text-sm text-red-600">
          {getApiErrorMessage(query.error, 'Müşteriler yüklenemedi.')}
        </p>
      )}

      {query.isSuccess && (
        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-3">Müşteri No</th>
                <th className="px-4 py-3">Ad Soyad / Unvan</th>
                <th className="px-4 py-3">Tür</th>
                <th className="px-4 py-3">Telefon</th>
                <th className="px-4 py-3">Risk</th>
                <th className="px-4 py-3">Kimlik</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {query.data.items.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-6 text-center text-slate-500">
                    Kayıt bulunamadı.
                  </td>
                </tr>
              ) : (
                query.data.items.map((customer) => (
                  <tr key={customer.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3">
                      <Link href={`/customers/${customer.id}`} className="font-medium text-slate-900 underline-offset-2 hover:underline">
                        {customer.customerNo}
                      </Link>
                    </td>
                    <td className="px-4 py-3 text-slate-700">{customer.fullName}</td>
                    <td className="px-4 py-3 text-slate-500">{customer.type === 'INDIVIDUAL' ? 'Bireysel' : 'Kurumsal'}</td>
                    <td className="px-4 py-3 text-slate-500">{customer.phone}</td>
                    <td className="px-4 py-3 text-slate-500">{RISK_LEVEL_LABELS[customer.riskLevel]}</td>
                    <td className="px-4 py-3 text-slate-400">
                      {[
                        customer.hasNationalId && 'TCKN',
                        customer.hasPassport && 'Pasaport',
                        customer.hasTaxNo && 'VKN',
                      ]
                        .filter(Boolean)
                        .join(', ') || '—'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
          <Pagination page={query.data.page} pageSize={query.data.pageSize} total={query.data.total} onPageChange={setPage} />
        </div>
      )}
    </div>
  );
}
