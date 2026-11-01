'use client';

import {
  istanbulIsoDay,
  PAYMENT_METHOD_LABELS,
  paymentMethodSchema,
  RECEIVABLE_TYPE_LABELS,
  receivableTypeSchema,
  REPORT_TYPE_LABELS,
  reportTypeSchema,
  type ExportFormatInput,
  type PaymentMethodInput,
  type ReceivableTypeInput,
  type ReportTypeInput,
} from '@alacak-takip/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useCallback, useState } from 'react';

import { AgingDrillThrough, type AgingCell } from './_components/aging-drill-through';
import { ReportTable, type ReportRowAction } from './_components/report-table';
import { BranchSelect, StaffSelect } from '../_components/filters/lookup-selects';
import type { ToastItem } from '../_components/toast';
import { ToastStack } from '../_components/toast';
import { agingCustomersHref } from '@/lib/drilldown';
import { getApiErrorMessage } from '@/lib/errors';
import { useKeyedIdempotency } from '@/lib/idempotency';
import { getExportStatus, getReport, requestExport } from '@/lib/report-api';
import type { ExportReadyPayload, ReportFilters, ReportRow, RequestExportInput } from '@/lib/report-types';
import { useExportReadyNotifications, useRealtimeDashboard } from '@/lib/socket';
import { useAuthStore } from '@/store/auth.store';

// reports.repository.ts's own query comments: aging/cash-flow are
// point-in-time snapshots and never take a date range; the other three do
// (export.service.ts's requestExport rejects them without one).
const REPORTS_NEEDING_DATE_RANGE: ReadonlySet<ReportTypeInput> = new Set(['FINANCIAL_SUMMARY', 'COLLECTION_REPORT', 'STAFF_PERFORMANCE', 'MONTHLY_SUMMARY', 'DEBT_ADJUSTMENTS', 'BRANCH_PERFORMANCE']);
// Reports that can be narrowed to one person (an agent is always narrowed
// to themselves server-side).
const REPORTS_WITH_STAFF_FILTER: ReadonlySet<ReportTypeInput> = new Set(['COLLECTION_REPORT', 'MONTHLY_SUMMARY']);
const EXPORT_FORMAT_LABELS: Record<ExportFormatInput, string> = { CSV: 'CSV', EXCEL: 'Excel', PDF: 'PDF' };

// İstanbul calendar days, not UTC: between 00:00 and 03:00 the UTC day (and
// on the 1st, the UTC month) is still the previous one.
const todayInputValue = (): string => istanbulIsoDay(new Date());
const startOfMonthInputValue = (): string => `${todayInputValue().slice(0, 8)}01`;

// Aylık Özet picks months ("YYYY-MM"): by default the last six, this one
// included. The server widens any range to whole months, so the first day
// of each picked month is all it needs.
const thisMonthInputValue = (): string => todayInputValue().slice(0, 7);
const monthsBackInputValue = (n: number): string => {
  const [y = 0, m = 1] = thisMonthInputValue().split('-').map(Number);
  const index = y * 12 + (m - 1) - n;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;
};

export default function ReportsPage() {
  const router = useRouter();
  const role = useAuthStore((s) => s.user?.role);
  const canFilterByBranch = role === 'ACCOUNTING' || role === 'GENERAL_MANAGER';
  const canFilterByStaff = canFilterByBranch || role === 'BRANCH_MANAGER';

  const [reportType, setReportType] = useState<ReportTypeInput>('FINANCIAL_SUMMARY');
  const [dateFrom, setDateFrom] = useState(startOfMonthInputValue());
  const [dateTo, setDateTo] = useState(todayInputValue());
  const [monthFrom, setMonthFrom] = useState(monthsBackInputValue(5));
  const [monthTo, setMonthTo] = useState(thisMonthInputValue());
  const [branchId, setBranchId] = useState('');
  const [staffId, setStaffId] = useState('');
  const [method, setMethod] = useState<PaymentMethodInput | ''>('');
  const [receivableType, setReceivableType] = useState<ReceivableTypeInput | ''>('');
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [agingCell, setAgingCell] = useState<AgingCell | null>(null);

  const needsDateRange = REPORTS_NEEDING_DATE_RANGE.has(reportType);
  const isMonthly = reportType === 'MONTHLY_SUMMARY';
  const hasStaffFilter = REPORTS_WITH_STAFF_FILTER.has(reportType);

  const range = isMonthly
    ? monthFrom && monthTo
      ? { dateFrom: `${monthFrom}-01`, dateTo: `${monthTo}-01` }
      : null
    : dateFrom && dateTo
      ? { dateFrom, dateTo }
      : null;
  const filters: ReportFilters = {
    ...(needsDateRange && range ? range : {}),
    ...(branchId ? { branchId } : {}),
    ...(hasStaffFilter && staffId ? { staffId } : {}),
    ...(reportType === 'COLLECTION_REPORT' && method ? { method } : {}),
    ...(receivableType ? { receivableType } : {}),
  };

  const reportQuery = useQuery({
    queryKey: ['report', reportType, filters],
    queryFn: () => getReport(reportType, filters),
    enabled: !needsDateRange || range !== null,
  });

  // §30 "Her satır tıklanabilir olmalı ve ilgili müşteri listesine
  // açılmalıdır": Müşterileri Gör opens /customers filtered to that row
  // (bucket, branch, Alacak Türü). Overdue rows also open their
  // installments below the table (Vadesi Gelmemiş has none overdue).
  const customersRowAction: ReportRowAction = {
    label: 'Müşterileri Gör',
    enabled: (row: ReportRow) => typeof row['bucket'] === 'string',
    onSelect: (row: ReportRow) => router.push(agingCustomersHref(row, receivableType || undefined)),
  };
  const agingRowAction: ReportRowAction = {
    label: 'Taksitleri Gör',
    enabled: (row: ReportRow) => typeof row['bucket'] === 'string' && row['bucket'] !== 'NOT_DUE',
    onSelect: (row: ReportRow) => {
      const branch = row['branchId'];
      setAgingCell({ bucket: row['bucket'] as string, branchId: typeof branch === 'string' ? branch : null });
    },
  };

  const dismissToast = (id: string): void => setToasts((prev) => prev.filter((t) => t.id !== id));

  const onExportReady = useCallback((payload: ExportReadyPayload) => {
    setToasts((prev) => [
      ...prev,
      {
        id: crypto.randomUUID(),
        message: `${REPORT_TYPE_LABELS[payload.reportType]} (${EXPORT_FORMAT_LABELS[payload.format]}) hazır.`,
        href: payload.downloadUrl,
        linkLabel: 'İndir',
      },
    ]);
  }, []);
  useExportReadyNotifications(onExportReady);
  // Live refresh when a collection is posted/cancelled in the branch being
  // viewed — the same dashboard:invalidate signal also invalidates ['report'].
  useRealtimeDashboard(branchId || undefined);

  // A key per distinct export request while it is in flight: a double-click
  // on the same export queues one job, not two (INV-13).
  const { keyFor, release } = useKeyedIdempotency();
  const watchExport = useCallback((jobId: string) => {
    const startedAt = Date.now();
    const check = async (): Promise<void> => {
      try {
        const { status } = await getExportStatus(jobId);
        if (status === 'completed') return;
        if (status === 'failed') {
          setToasts((prev) => [
            ...prev,
            { id: crypto.randomUUID(), message: 'Rapor oluşturulamadı. Lütfen tekrar deneyin; sorun sürerse sistem yöneticisine bildirin.' },
          ]);
          return;
        }
      } catch {
        // a dropped poll is retried below
      }
      if (Date.now() - startedAt < 5 * 60_000) setTimeout(() => void check(), 5_000);
    };
    setTimeout(() => void check(), 5_000);
  }, []);

  const exportMutation = useMutation({
    mutationFn: (input: RequestExportInput) => requestExport(input, keyFor(JSON.stringify(input))),
    onSettled: (_data, _error, input) => {
      release(JSON.stringify(input));
    },
      onSuccess: (data) => {
      setToasts((prev) => [
        ...prev,
        { id: crypto.randomUUID(), message: 'Dışa aktarma başlatıldı. Hazır olduğunda bildirim alacaksınız.' },
      ]);
      watchExport(data.jobId);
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
            onChange={(e) => {
              setReportType(e.target.value as ReportTypeInput);
              setAgingCell(null);
            }}
            className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
          >
            {reportTypeSchema.options.map((type) => (
              <option key={type} value={type}>
                {REPORT_TYPE_LABELS[type]}
              </option>
            ))}
          </select>
        </label>

        {isMonthly && (
          <>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-slate-600">Başlangıç Ayı</span>
              <input
                type="month"
                value={monthFrom}
                max={monthTo || undefined}
                onChange={(e) => setMonthFrom(e.target.value)}
                className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-slate-600">Bitiş Ayı</span>
              <input
                type="month"
                value={monthTo}
                min={monthFrom || undefined}
                onChange={(e) => setMonthTo(e.target.value)}
                className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
              />
            </label>
          </>
        )}

        {needsDateRange && !isMonthly && (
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
            <span className="text-slate-600">Şube</span>
            <BranchSelect
              value={branchId}
              onChange={(id) => {
                setBranchId(id);
                setStaffId('');
                setAgingCell(null);
              }}
            />
          </label>
        )}

        {hasStaffFilter && canFilterByStaff && (
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-slate-600">Personel</span>
            <StaffSelect value={staffId} onChange={setStaffId} branchId={branchId || undefined} />
          </label>
        )}

        <label className="flex flex-col gap-1 text-sm">
          <span className="text-slate-600">Alacak Türü</span>
          <select
            value={receivableType}
            onChange={(e) => setReceivableType(e.target.value as ReceivableTypeInput | '')}
            className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
          >
            <option value="">Tedavi ve Ortodonti</option>
            {receivableTypeSchema.options.map((t) => (
              <option key={t} value={t}>
                {RECEIVABLE_TYPE_LABELS[t]}
              </option>
            ))}
          </select>
        </label>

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
                  {PAYMENT_METHOD_LABELS[m] ?? m}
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
      {isMonthly && reportQuery.isSuccess && reportQuery.data.length > 0 && (
        <p className="text-xs leading-relaxed text-slate-500">
          <strong className="font-medium text-slate-700">Toplam Borçlandırma:</strong> o ay satışı yapılan (aktifleştirilen) dosyaların toplam tutarı.{' '}
          <strong className="font-medium text-slate-700">Alınması Gereken:</strong> vadesi o ayda olan taksitler.{' '}
          <strong className="font-medium text-slate-700">Alınan:</strong> aynı taksitlere bugüne kadar yapılan ödemeler (ödeme hangi ay yapılmış olursa olsun).{' '}
          <strong className="font-medium text-slate-700">Alınamayan:</strong> aradaki fark; içinde bulunulan ve gelecek aylarda vadesi henüz gelmemiş
          taksitleri de içerir. <strong className="font-medium text-slate-700">Aktif Dosya:</strong> o ay vadesi gelen taksiti olan dosya sayısı (toplam
          satırında her dosya bir kez sayılır).
        </p>
      )}
      {reportQuery.isSuccess && (
        <ReportTable
          reportType={reportType}
          rows={reportQuery.data}
          {...(reportType === 'AGING_REPORT' ? { rowActions: [customersRowAction, agingRowAction] } : {})}
        />
      )}
      {reportType === 'AGING_REPORT' && agingCell && <AgingDrillThrough cell={{ ...agingCell, receivableType: receivableType || null }} onClose={() => setAgingCell(null)} />}
    </div>
  );
}
