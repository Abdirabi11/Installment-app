import { formatDateTr, PAYMENT_METHOD_LABELS as PAYMENT_METHOD_NAMES, RECEIVABLE_TYPE_LABELS, REPORT_TYPE_LABELS, type ReportLookups, type RequestExportInput } from '@alacak-takip/shared';
import { Role } from '@prisma/client';
import type { Job } from 'bullmq';

import { prisma } from '../db.js';
import { getDownloadUrl, uploadBuffer } from '../files/s3.service.js';
import { exportQueue, type ExportJobData, type ExportJobResult } from '../jobs/queues.js';
import {
  getAgingReport,
  getBranchPerformance,
  getOverdueClasses,
  getCashFlowProjection,
  getCollectionReport,
  getDebtAdjustmentReport,
  getFinancialSummary,
  getMonthlySummary,
  getStaffPerformance,
} from '../repositories/sql/reports.repository.js';
import type { AuthContext } from '../security/authContext.js';
import { DomainError, ForbiddenError, NotFoundError } from '../security/errors.js';
import { resolveBranchStaffScope } from '../security/scope.js';
import { emitToUser } from '../realtime/emitter.js';
import { istanbulDbDate } from '../services/localDate.util.js';
import { monthlySummaryRange } from '../services/report.service.js';
import { readAgingClasses } from '../services/settings.service.js';
import { buildCsv, buildExcelWorkbook, buildPdfReport, type ReportDocument, type ReportRow } from './renderers.js';

// Reports that read a historical window need one; aging/cash-flow are
// point-in-time snapshots (as of today) and never take a date range — see
// reports.repository.ts's own notes on each query.
const REPORTS_REQUIRING_DATE_RANGE: ReadonlySet<ExportJobData['reportType']> = new Set([
  'FINANCIAL_SUMMARY',
  'COLLECTION_REPORT',
  'STAFF_PERFORMANCE',
  'MONTHLY_SUMMARY',
  'DEBT_ADJUSTMENTS',
  'BRANCH_PERFORMANCE',
]);

const EXTENSION_FOR_FORMAT: Record<ExportJobData['format'], string> = { CSV: 'csv', EXCEL: 'xlsx', PDF: 'pdf' };
const CONTENT_TYPE_FOR_FORMAT: Record<ExportJobData['format'], string> = {
  CSV: 'text/csv; charset=utf-8',
  EXCEL: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  PDF: 'application/pdf',
};

export type RequestExportResult = { jobId: string };

// §16: "the endpoint returns 202 with a job id, the worker generates ...".
// This function only validates and enqueues — the actual SQL/render/upload
// work happens in runExport(), invoked by the export Worker in worker.ts.
export const requestExport = async (auth: AuthContext, input: RequestExportInput): Promise<RequestExportResult> => {
  if (REPORTS_REQUIRING_DATE_RANGE.has(input.reportType) && (!input.dateFrom || !input.dateTo)) {
    throw new DomainError('DATE_RANGE_REQUIRED', `${input.reportType} requires both dateFrom and dateTo`);
  }

  // Refuse an unusable month range now, not in the worker after the 202.
  if (input.reportType === 'MONTHLY_SUMMARY' && input.dateFrom && input.dateTo) {
    monthlySummaryRange(input.dateFrom, input.dateTo);
  }

  const scope = resolveBranchStaffScope(auth, input);

  const job = await exportQueue.add('generate', {
    reportType: input.reportType,
    format: input.format,
    requestedById: auth.userId,
    filters: {
      ...(input.dateFrom !== undefined ? { dateFrom: input.dateFrom.toISOString() } : {}),
      ...(input.dateTo !== undefined ? { dateTo: input.dateTo.toISOString() } : {}),
      ...(scope.branchId !== undefined ? { branchId: scope.branchId } : {}),
      ...(scope.staffId !== undefined ? { staffId: scope.staffId } : {}),
      ...(input.reportType === 'COLLECTION_REPORT' && input.method !== undefined ? { method: input.method } : {}),
      ...(input.receivableType !== undefined ? { receivableType: input.receivableType } : {}),
    },
  });

  if (!job.id) {
    throw new Error('exportQueue.add did not return a job id');
  }
  return { jobId: job.id };
};

export type ExportStatusResult = { status: string; downloadUrl?: string };

export const getExportStatus = async (auth: AuthContext, jobId: string): Promise<ExportStatusResult> => {
  const job = await exportQueue.getJob(jobId);
  if (!job) {
    throw new NotFoundError('Export job not found');
  }

  // Only the requester or a manager-tier role may poll someone else's
  // export — the file itself may contain other branches' financial data.
  const isPrivileged = auth.role === Role.ACCOUNTING || auth.role === Role.GENERAL_MANAGER;
  if (job.data.requestedById !== auth.userId && !isPrivileged) {
    throw new ForbiddenError('This export was requested by a different user');
  }

  const state = await job.getState();
  if (state === 'completed') {
    // Signed afresh on every poll: the URL stored when the job finished
    // expired 5 minutes later (§18 short-lived URLs), but the file is still
    // there — a later poll must still get a working link.
    const result = job.returnvalue as ExportJobResult;
    return { status: state, downloadUrl: await getDownloadUrl(result.storageKey, result.fileName) };
  }
  return { status: state };
};

const fetchReportRows = async (data: ExportJobData): Promise<ReportRow[]> => {
  const { reportType, filters } = data;
  switch (reportType) {
    case 'FINANCIAL_SUMMARY':
      return getFinancialSummary(new Date(filters.dateFrom as string), new Date(filters.dateTo as string), filters.branchId, filters.receivableType);
    case 'COLLECTION_REPORT':
      return getCollectionReport(new Date(filters.dateFrom as string), new Date(filters.dateTo as string), filters.groupBy ?? 'DAY', {
        ...(filters.branchId !== undefined ? { branchId: filters.branchId } : {}),
        ...(filters.staffId !== undefined ? { staffId: filters.staffId } : {}),
        ...(filters.method !== undefined ? { method: filters.method } : {}),
        ...(filters.receivableType !== undefined ? { receivableType: filters.receivableType } : {}),
      });
    case 'AGING_REPORT':
      return getAgingReport(istanbulDbDate(new Date()), filters.branchId, filters.receivableType);
    case 'CASH_FLOW':
      return getCashFlowProjection(istanbulDbDate(new Date()), filters.branchId, filters.receivableType);
    case 'STAFF_PERFORMANCE':
      return getStaffPerformance(new Date(filters.dateFrom as string), new Date(filters.dateTo as string), filters.branchId, filters.receivableType);
    case 'MONTHLY_SUMMARY': {
      const { start, end } = monthlySummaryRange(new Date(filters.dateFrom as string), new Date(filters.dateTo as string));
      return getMonthlySummary(start, end, {
        ...(filters.branchId !== undefined ? { branchId: filters.branchId } : {}),
        ...(filters.staffId !== undefined ? { staffId: filters.staffId } : {}),
        ...(filters.receivableType !== undefined ? { receivableType: filters.receivableType } : {}),
      });
    }
    case 'BRANCH_PERFORMANCE':
      return getBranchPerformance(new Date(filters.dateFrom as string), new Date(filters.dateTo as string), istanbulDbDate(new Date()), filters.branchId, filters.receivableType);
    case 'OVERDUE_CLASSES':
      return getOverdueClasses(istanbulDbDate(new Date()), await readAgingClasses(), {
        branchId: filters.branchId,
        staffId: filters.staffId,
        receivableType: filters.receivableType,
      });
    case 'DEBT_ADJUSTMENTS':
      return getDebtAdjustmentReport(new Date(filters.dateFrom as string), new Date(filters.dateTo as string), {
        branchId: filters.branchId,
        staffId: filters.staffId,
        receivableType: filters.receivableType,
      });
  }
};

// Names behind the ids in the rows (already scoped by the query that
// produced them) and in the filters — one query each, not one per row.
const lookupsFor = async (rows: readonly ReportRow[], filters: ExportJobData['filters']): Promise<ReportLookups> => {
  const ids = (key: string): string[] => rows.map((r) => r[key]).filter((v): v is string => typeof v === 'string');
  const branchIds = [...new Set([...ids('branchId'), ...(filters.branchId ? [filters.branchId] : [])])];
  const staffIds = [...new Set([...ids('staffId'), ...(filters.staffId ? [filters.staffId] : [])])];
  const [branches, staff] = await Promise.all([
    branchIds.length ? prisma.branch.findMany({ where: { id: { in: branchIds } }, select: { id: true, name: true } }) : [],
    staffIds.length ? prisma.user.findMany({ where: { id: { in: staffIds } }, select: { id: true, fullName: true } }) : [],
  ]);
  const branchNames = new Map(branches.map((b) => [b.id, b.name]));
  const staffNames = new Map(staff.map((u) => [u.id, u.fullName]));
  return {
    branchName: (id) => (id ? (branchNames.get(id) ?? null) : null),
    staffName: (id) => (id ? (staffNames.get(id) ?? null) : null),
  };
};

const GENERATED_AT = new Intl.DateTimeFormat('tr-TR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Istanbul' });

// What the file shows under its title: the period and filters it covers,
// and when it was produced — a printed report must say what it is.
const metaFor = (data: ExportJobData, lookups: ReportLookups, now: Date): ReportDocument['meta'] => {
  const f = data.filters;
  const scope = [
    f.branchId ? (lookups.branchName(f.branchId) ?? 'Bilinmeyen şube') : 'Tüm şubeler',
    ...(f.staffId ? [lookups.staffName(f.staffId) ?? 'Bilinmeyen personel'] : []),
    ...(f.method ? [PAYMENT_METHOD_NAMES[f.method] ?? f.method] : []),
    f.receivableType ? RECEIVABLE_TYPE_LABELS[f.receivableType] : 'Tedavi ve Ortodonti',
  ].join(' · ');
  return [
    f.dateFrom && f.dateTo
      ? { label: 'Dönem', value: `${formatDateTr(new Date(f.dateFrom))} – ${formatDateTr(new Date(f.dateTo))}` }
      : { label: 'Tarih', value: `${formatDateTr(now)} itibarıyla` },
    { label: 'Kapsam', value: scope },
    { label: 'Oluşturulma', value: GENERATED_AT.format(now) },
  ];
};

// "Yaşlandırma Raporu 2026-09-30.pdf" — the name the browser saves it as.
const fileNameFor = (data: ExportJobData, now: Date): string => {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Istanbul' }).format(now); // YYYY-MM-DD
  return `${REPORT_TYPE_LABELS[data.reportType].replace(/\//g, '-')} ${day}.${EXTENSION_FOR_FORMAT[data.format]}`;
};

// Query → names → rendered file, with no storage involved: what runExport
// uploads, and what a preview or a test can render on its own. Fetches via
// the same raw-SQL repository the live report endpoints use (one source of
// truth for "what the numbers are"), renders through the same report
// columns the web table uses (Turkish headers, names, lira).
export const renderExport = async (data: ExportJobData, now: Date = new Date()): Promise<{ buffer: Buffer; fileName: string; contentType: string }> => {
  const rows = await fetchReportRows(data);
  const lookups = await lookupsFor(rows, data.filters);
  const doc: ReportDocument = {
    reportType: data.reportType,
    title: REPORT_TYPE_LABELS[data.reportType],
    meta: metaFor(data, lookups, now),
    rows,
    lookups,
  };
  const buffer = data.format === 'CSV' ? buildCsv(doc) : data.format === 'EXCEL' ? await buildExcelWorkbook(doc) : await buildPdfReport(doc);
  return { buffer, fileName: fileNameFor(data, now), contentType: CONTENT_TYPE_FOR_FORMAT[data.format] };
};

// The actual work — called from the export Worker (worker.ts), never from
// an HTTP handler: renders, uploads, and signs a download URL that names
// the file.
export const runExport = async (data: ExportJobData, jobId: string, now: Date = new Date()): Promise<ExportJobResult> => {
  const { buffer, fileName, contentType } = await renderExport(data, now);

  // exports/{userId}/{...} — distinct from documents' {customerId}/{documentId}
  // convention (§18): this isn't customer-owned content, it's a report the
  // requesting staff member generated for themselves.
  // Keyed by the job id: unique per export (two exports finishing in the
  // same millisecond can't collide), and a retried job overwrites its own
  // earlier partial upload rather than leaving a second file.
  const storageKey = `exports/${data.requestedById}/${jobId}.${EXTENSION_FOR_FORMAT[data.format]}`;

  await uploadBuffer(storageKey, buffer, contentType);
  const downloadUrl = await getDownloadUrl(storageKey, fileName);

  return { downloadUrl, storageKey, fileName };
};

// The report-export worker's job body (worker.ts). §16/§21: when the file
// is ready, the requester is told over Socket.IO — the user:{id} room, via
// the Redis emitter, so it reaches whichever API instance holds their
// socket — with the job id (to match their request) and a short-lived URL.
export type ExportReadyEvent = {
  jobId: string;
  reportType: ExportJobData['reportType'];
  format: ExportJobData['format'];
  downloadUrl: string;
};

export const processExportJob = async (job: Job<ExportJobData, ExportJobResult>): Promise<ExportJobResult> => {
  if (!job.id) {
    throw new Error('export job has no id');
  }
  const result = await runExport(job.data, job.id);
  const event: ExportReadyEvent = { jobId: job.id, reportType: job.data.reportType, format: job.data.format, downloadUrl: result.downloadUrl };
  emitToUser(job.data.requestedById, 'export:ready', event);
  return result;
};
