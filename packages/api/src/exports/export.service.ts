import type { RequestExportInput } from '@alacak-takip/shared';
import { Role } from '@prisma/client';
import type { Job } from 'bullmq';

import { getDownloadUrl, uploadBuffer } from '../files/s3.service.js';
import { exportQueue, type ExportJobData, type ExportJobResult } from '../jobs/queues.js';
import {
  getAgingReport,
  getCashFlowProjection,
  getCollectionReport,
  getFinancialSummary,
  getStaffPerformance,
} from '../repositories/sql/reports.repository.js';
import type { AuthContext } from '../security/authContext.js';
import { DomainError, ForbiddenError, NotFoundError } from '../security/errors.js';
import { resolveBranchStaffScope } from '../security/scope.js';
import { emitToUser } from '../realtime/emitter.js';
import { buildCsv, buildExcelWorkbook, buildPdfReport, type ReportRow } from './renderers.js';

// Reports that read a historical window need one; aging/cash-flow are
// point-in-time snapshots (as of today) and never take a date range — see
// reports.repository.ts's own notes on each query.
const REPORTS_REQUIRING_DATE_RANGE: ReadonlySet<ExportJobData['reportType']> = new Set([
  'FINANCIAL_SUMMARY',
  'COLLECTION_REPORT',
  'STAFF_PERFORMANCE',
]);

const REPORT_TITLES: Record<ExportJobData['reportType'], string> = {
  FINANCIAL_SUMMARY: 'Financial Summary',
  COLLECTION_REPORT: 'Collection Report',
  AGING_REPORT: 'Aging Report',
  CASH_FLOW: '30-60-90 Cash Flow Projection',
  STAFF_PERFORMANCE: 'Staff Performance',
};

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
    return { status: state, downloadUrl: await getDownloadUrl(result.storageKey) };
  }
  return { status: state };
};

const fetchReportRows = async (data: ExportJobData): Promise<ReportRow[]> => {
  const { reportType, filters } = data;
  switch (reportType) {
    case 'FINANCIAL_SUMMARY':
      return getFinancialSummary(new Date(filters.dateFrom as string), new Date(filters.dateTo as string), filters.branchId);
    case 'COLLECTION_REPORT':
      return getCollectionReport(new Date(filters.dateFrom as string), new Date(filters.dateTo as string), filters.groupBy ?? 'DAY', {
        ...(filters.branchId !== undefined ? { branchId: filters.branchId } : {}),
        ...(filters.staffId !== undefined ? { staffId: filters.staffId } : {}),
      });
    case 'AGING_REPORT':
      return getAgingReport(filters.branchId);
    case 'CASH_FLOW':
      return getCashFlowProjection(filters.branchId);
    case 'STAFF_PERFORMANCE':
      return getStaffPerformance(new Date(filters.dateFrom as string), new Date(filters.dateTo as string), filters.branchId);
  }
};

// The actual work — called from the export Worker (worker.ts), never from
// an HTTP handler. Fetches via the same raw-SQL repository the live report
// endpoints use (one source of truth for "what the numbers are"), renders,
// uploads, and signs a download URL.
export const runExport = async (data: ExportJobData, jobId: string): Promise<ExportJobResult> => {
  const rows = await fetchReportRows(data);
  const title = REPORT_TITLES[data.reportType];

  const buffer =
    data.format === 'CSV' ? buildCsv(rows) : data.format === 'EXCEL' ? await buildExcelWorkbook(title, rows) : await buildPdfReport(title, rows);

  const ext = EXTENSION_FOR_FORMAT[data.format];
  // exports/{userId}/{...} — distinct from documents' {customerId}/{documentId}
  // convention (§18): this isn't customer-owned content, it's a report the
  // requesting staff member generated for themselves.
  // Keyed by the job id: unique per export (two exports finishing in the
  // same millisecond can't collide), and a retried job overwrites its own
  // earlier partial upload rather than leaving a second file.
  const storageKey = `exports/${data.requestedById}/${jobId}.${ext}`;

  await uploadBuffer(storageKey, buffer, CONTENT_TYPE_FOR_FORMAT[data.format]);
  const downloadUrl = await getDownloadUrl(storageKey);

  return { downloadUrl, storageKey };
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
