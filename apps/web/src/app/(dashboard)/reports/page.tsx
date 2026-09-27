'use client';

import { paymentMethodSchema, reportTypeSchema, type PaymentMethodInput, type ReportTypeInput } from '@alacak-takip/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useCallback, useState } from 'react';

import { ReportTable } from './_components/report-table';
import type { ToastItem } from '../_components/toast';
import { ToastStack } from '../_components/toast';
import { getApiErrorMessage } from '@/lib/errors';
import { useKeyedIdempotency } from '@/lib/idempotency';
import { getReport, requestExport } from '@/lib/report-api';
import type { ExportReadyPayload, ReportFilters, RequestExportInput } from '@/lib/report-types';
import { useExportReadyNotifications } from '@/lib/socket';
import { useAuthStore } from '@/store/auth.store';

const REPORT_TYPE_LABELS: Record<ReportTypeInput, string> = {
  FINANCIAL_SUMMARY: 'Finansal Özet',
  COLLECTION_REPORT: 'Tahsilat Raporu',
  AGING_REPORT: 'Yaşlandırma Raporu',
  CASH_FLOW: '30/60/90 Nakit Akışı',
  STAFF_PERFORMANCE: 'Personel Performansı',
};

// reports.repository.ts's own query comments: aging/cash-flow are
// point-in-time snapshots and never take a date range; the other three do
// (export.service.ts's requestExport rejects them without one).
const REPORTS_NEEDING_DATE_RANGE: ReadonlySet<ReportTypeInput> = new Set(['FINANCIAL_SUMMARY', 'COLLECTION_REPORT', 'STAFF_PERFORMANCE']);
const PAYMENT_METHOD_LABELS: Record<PaymentMethodInput, string> = {
  CASH: 'Nakit',
  TRANSFER: 'Havale',
  EFT: 'EFT',
  CREDIT_CARD: 'Kredi Kartı',
  CHEQUE: 'Çek',
  PROMISSORY_NOTE: 'Senet',
  OTHER: 'Diğer',
};

const todayInputValue = (): string => new Date().toISOString().slice(0, 10);
const startOfMonthInputValue = (): string => {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)).toISOString().slice(0, 10);
};

export default function ReportsPage() {
  const role = useAuthStore((s) => s.user?.role);
  const canFilterByBranch = role === 'ACCOUNTING' || role === 'GENERAL_MANAGER';
  const canFilterByStaff = canFilterByBranch || role === 'BRANCH_MANAGER';

  const [reportType, setReportType] = useState<ReportTypeInput>('FINANCIAL_SUMMARY');
  const [dateFrom, setDateFrom] = useState(startOfMonthInputValue());
  const [dateTo, setDateTo] = useState(todayInputValue());
  const [branchId, setBranchId] = useState('');
  const [staffId, setStaffId] = useState('');
  const [method, setMethod] = useState<PaymentMethodInput | ''>('');
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const needsDateRange = REPORTS_NEEDING_DATE_RANGE.has(reportType);

  const filters: ReportFilters = {
    ...(needsDateRange ? { dateFrom, dateTo } : {}),
    ...(branchId ? { branchId } : {}),
    ...(reportType === 'COLLECTION_REPORT' && staffId ? { staffId } : {}),
    ...(reportType === 'COLLECTION_REPORT' && method ? { method } : {}),
  };

  const reportQuery = useQuery({
    queryKey: ['report', reportType, filters],
    queryFn: () => getReport(reportType, filters),
    enabled: !needsDateRange || (!!dateFrom && !!dateTo),
  });

  const dismissToast = (id: string): void => setToasts((prev) => prev.filter((t) => t.id !== id));

  const onExportReady = useCallback((payload: ExportReadyPayload) => {
    setToasts((prev) => [
      ...prev,
      {
        id: crypto.randomUUID(),
        message: `${REPORT_TYPE_LABELS[payload.reportType]} (${payload.format}) hazır.`,
        href: payload.downloadUrl,
        linkLabel: 'İndir',
      },
    ]);
  }, []);
  useExportReadyNotifications(onExportReady);

  // A key per distinct export request while it is in flight: a double-click
  // on the same export queues one job, not two (INV-13).
  const { keyFor, release } = useKeyedIdempotency();

  const exportMutation = useMutation({
    mutationFn: (input: RequestExportInput) => requestExport(input, keyFor(JSON.stringify(input))),
    onSettled: (_data, _error, input) => {
      release(JSON.stringify(input));
    },
    onSuccess: () => {
      setToasts((prev) => [
        ...prev,
        { id: crypto.randomUUID(), message: 'Dışa aktarma başlatıldı. Hazır olduğunda bildirim alacaksınız.' },
      ]);
    },
  });

  const handleExport = (format: 'CSV' | 'EXCEL' | 'PDF'): void => {
    exportMutation.mutate({ reportType, format, ...filters });
  };

  return (
    <div className="flex flex-col gap-6">
      <ToastStack toasts={toasts} onDismiss={dismissToast} />

      <h1 className="text-xl font-semibold text-slate-900">Raporlar</h1>

      <div className="flex flex-wrap items-end gap-4 rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-slate-600">Rapor Türü</span>
          <select
            value={reportType}
            onChange={(e) => setReportType(e.target.value as ReportTypeInput)}
            className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
          >
            {reportTypeSchema.options.map((type) => (
              <option key={type} value={type}>
                {REPORT_TYPE_LABELS[type]}
              </option>
            ))}
          </select>
        </label>

        {needsDateRange && (
          <>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-slate-600">Başlangıç Tarihi</span>
              <input
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-slate-600">Bitiş Tarihi</span>
              <input
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
              />
            </label>
          </>
        )}

        {canFilterByBranch && (
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-slate-600">Şube (ID)</span>
            <input
              type="text"
              placeholder="Tüm şubeler"
              value={branchId}
              onChange={(e) => setBranchId(e.target.value)}
              className="w-48 rounded-md border border-slate-300 px-2 py-1.5 text-sm"
            />
          </label>
        )}

        {reportType === 'COLLECTION_REPORT' && canFilterByStaff && (
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-slate-600">Personel (ID)</span>
            <input
              type="text"
              placeholder="Tüm personel"
              value={staffId}
              onChange={(e) => setStaffId(e.target.value)}
              className="w-48 rounded-md border border-slate-300 px-2 py-1.5 text-sm"
            />
          </label>
        )}

        {reportType === 'COLLECTION_REPORT' && (
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-slate-600">Ödeme Yöntemi</span>
            <select
              value={method}
              onChange={(e) => setMethod(e.target.value as PaymentMethodInput | '')}
              className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
            >
              <option value="">Tümü</option>
              {paymentMethodSchema.options.map((m) => (
                <option key={m} value={m}>
                  {PAYMENT_METHOD_LABELS[m]}
                </option>
              ))}
            </select>
          </label>
        )}

        <div className="ml-auto flex gap-2">
          <button
            type="button"
            onClick={() => handleExport('CSV')}
            disabled={exportMutation.isPending}
            className="rounded-md border border-slate-300 px-4 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            CSV&apos;ye Aktar
          </button>
          <button
            type="button"
            onClick={() => handleExport('EXCEL')}
            disabled={exportMutation.isPending}
            className="rounded-md border border-slate-300 px-4 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Excel&apos;e Aktar
          </button>
          <button
            type="button"
            onClick={() => handleExport('PDF')}
            disabled={exportMutation.isPending}
            className="rounded-md border border-slate-300 px-4 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            PDF&apos;e Aktar
          </button>
        </div>
      </div>

      {exportMutation.isError && (
        <p role="alert" className="text-sm text-red-600">
          {getApiErrorMessage(exportMutation.error, 'Dışa aktarma başlatılamadı.')}
        </p>
      )}

      {reportQuery.isPending && <p className="text-sm text-slate-500">Yükleniyor…</p>}
      {reportQuery.isError && (
        <p role="alert" className="text-sm text-red-600">
          {getApiErrorMessage(reportQuery.error, 'Rapor yüklenemedi.')}
        </p>
      )}
      {reportQuery.isSuccess && <ReportTable rows={reportQuery.data} />}
    </div>
  );
}
