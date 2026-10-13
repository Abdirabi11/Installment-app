'use client';

import type { RiskLevelInput } from '@alacak-takip/shared';
import { useQuery } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';

import { BackButton } from '../../_components/back-button';
import { Tabs } from '../../_components/tabs';
import { AdvancesTab } from '../_components/advances-tab';
import { BranchAccessPanel } from '../_components/branch-access-panel';
import { DocumentsTab } from '../_components/documents-tab';
import { FilesTab } from '../_components/files-tab';
import { InteractionsTab } from '../_components/interactions-tab';
import { MaskedPiiDisplay } from '../_components/masked-pii-display';
import { PromisesTab } from '../_components/promises-tab';
import { TasksTab } from '../_components/tasks-tab';
import { getCustomer } from '@/lib/customer-api';
import { getApiErrorMessage } from '@/lib/errors';

const RISK_LEVEL_LABELS: Record<RiskLevelInput, string> = {
  LOW: 'Düşük',
  MEDIUM: 'Orta',
  HIGH: 'Yüksek',
  VERY_HIGH: 'Çok Yüksek',
};

const RISK_LEVEL_STYLES: Record<RiskLevelInput, string> = {
  LOW: 'bg-emerald-100 text-emerald-800',
  MEDIUM: 'bg-amber-100 text-amber-800',
  HIGH: 'bg-orange-100 text-orange-800',
  VERY_HIGH: 'bg-red-100 text-red-800',
};

const TAB_KEYS = ['files', 'interactions', 'promises', 'tasks', 'advances', 'documents'] as const;
type TabKey = (typeof TAB_KEYS)[number];

const isTabKey = (value: string | null): value is TabKey => TAB_KEYS.includes(value as TabKey);

export default function CustomerDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const searchParams = useSearchParams();
  const activeTab: TabKey = isTabKey(searchParams.get('tab')) ? (searchParams.get('tab') as TabKey) : 'files';

  const setActiveTab = (tab: string): void => {
    const next = new URLSearchParams(searchParams.toString());
    next.set('tab', tab);
    router.replace(`?${next.toString()}`, { scroll: false });
  };

  const query = useQuery({
    queryKey: ['customer', params.id],
    queryFn: () => getCustomer(params.id),
  });

  const isForbidden = isAxiosError(query.error) && query.error.response?.status === 403;
  const isNotFound = isAxiosError(query.error) && query.error.response?.status === 404;

  if (query.isPending) {
    return <p className="text-sm text-slate-500">Yükleniyor…</p>;
  }

  if (query.isError) {
    return (
      <div className="flex flex-col gap-4">
        <BackButton fallbackHref="/customers" />
        <p role="alert" className="text-sm text-red-600">
          {isForbidden
            ? 'Bu rol için müşteri verisine erişim bulunmuyor.'
            : isNotFound
              ? 'Müşteri bulunamadı.'
              : getApiErrorMessage(query.error, 'Müşteri yüklenemedi.')}
        </p>
      </div>
    );
  }

  const customer = query.data;
  const pickedCustomer = { id: customer.id, fullName: customer.fullName, customerNo: customer.customerNo };

  return (
    <div className="flex flex-col gap-6">
      <BackButton fallbackHref="/customers" />
      <div className="rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-3">
              <h1 className="text-xl font-semibold text-slate-900">{customer.fullName}</h1>
              <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${RISK_LEVEL_STYLES[customer.riskLevel]}`}>
                {RISK_LEVEL_LABELS[customer.riskLevel]} Risk
              </span>
            </div>
            <p className="mt-1 text-sm text-slate-500">
              {customer.customerNo} · {customer.type === 'INDIVIDUAL' ? 'Bireysel' : 'Kurumsal'}
            </p>
          </div>
          <Link
            href={`/customers/${customer.id}/edit`}
            className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Düzenle
          </Link>
        </div>

        <dl className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">Telefon</dt>
            <dd className="mt-1 text-sm text-slate-900">{customer.phone}</dd>
          </div>
          <div>
            <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">İkinci Telefon</dt>
            <dd className="mt-1 text-sm text-slate-900">{customer.phoneAlt ?? '—'}</dd>
          </div>
          <div>
            <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">E-posta</dt>
            <dd className="mt-1 text-sm text-slate-900">{customer.email ?? '—'}</dd>
          </div>
          <div>
            <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">Adres</dt>
            <dd className="mt-1 text-sm text-slate-900">{customer.address ?? '—'}</dd>
          </div>
          <MaskedPiiDisplay label="TCKN" value={customer.nationalId} />
          <MaskedPiiDisplay label="Pasaport No" value={customer.passportNo} />
          <MaskedPiiDisplay label="Vergi No" value={customer.taxNo} />
          <div>
            <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">Notlar</dt>
            <dd className="mt-1 text-sm text-slate-900">{customer.notes ?? '—'}</dd>
          </div>
        </dl>
      </div>

      <BranchAccessPanel customerId={customer.id} />

      <div className="flex flex-col gap-4">
        <Tabs
          tabs={[
            { key: 'files', label: 'Alacak Dosyaları' },
            { key: 'interactions', label: 'Görüşmeler' },
            { key: 'promises', label: 'Ödeme Sözleri' },
            { key: 'tasks', label: 'Görevler' },
            { key: 'advances', label: 'Avanslar' },
            { key: 'documents', label: 'Belgeler' },
          ]}
          activeKey={activeTab}
          onChange={setActiveTab}
        />

        {activeTab === 'files' && <FilesTab customerId={customer.id} />}
        {activeTab === 'promises' && <PromisesTab customer={pickedCustomer} />}
        {activeTab === 'tasks' && <TasksTab customer={pickedCustomer} />}
        {activeTab === 'advances' && <AdvancesTab customerId={customer.id} />}
        {activeTab === 'interactions' && <InteractionsTab customer={pickedCustomer} />}
        {activeTab === 'documents' && <DocumentsTab customerId={customer.id} />}
      </div>
    </div>
  );
}
