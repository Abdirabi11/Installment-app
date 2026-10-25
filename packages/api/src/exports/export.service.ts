import { formatDateTr, PAYMENT_METHOD_LABELS as PAYMENT_METHOD_NAMES, REPORT_TYPE_LABELS, type ReportLookups, type RequestExportInput } from '@alacak-takip/shared';
import { Role } from '@prisma/client';
import type { Job } from 'bullmq';

import { prisma } from '../db.js';
import { getDownloadUrl, uploadBuffer } from '../files/s3.service.js';
import { exportQueue, type ExportJobData, type ExportJobResult } from '../jobs/queues.js';
import {
  getAgingReport,
  getCashFlowProjection,
  getCollectionReport,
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
import { buildCsv, buildExcelWorkbook, buildPdfReport, type ReportDocument, type ReportRow } from './renderers.js';




const REPORTS_REQUIRING_DATE_RANGE: ReadonlySet<ExportJobData['reportType']> = new Set([
  'FINANCIAL_SUMMARY',
  'COLLECTION_REPORT',
  'STAFF_PERFORMANCE',
  'MONTHLY_SUMMARY',
]);

const EXTENSION_FOR_FORMAT: Record<ExportJobData['format'], string> = { CSV: 'csv', EXCEL: 'xlsx', PDF: 'pdf' };
const CONTENT_TYPE_FOR_FORMAT: Record<ExportJobData['format'], string> = {
  CSV: 'text/csv; charset=utf-8',
  EXCEL: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  PDF: 'application/pdf',
};

export type RequestExportResult = { jobId: string };




export const requestExport = async (auth: AuthContext, input: RequestExportInput): Promise<RequestExportResult> => {
  if (REPORTS_REQUIRING_DATE_RANGE.has(input.reportType) && (!input.dateFrom || !input.dateTo)) {
    throw new DomainError('DATE_RANGE_REQUIRED', `${input.reportType} requires both dateFrom and dateTo`);
  }

  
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

  
  
  const isPrivileged = auth.role === Role.ACCOUNTING || auth.role === Role.GENERAL_MANAGER;
  if (job.data.requestedById !== auth.userId && !isPrivileged) {
    throw new ForbiddenError('This export was requested by a different user');
  }

  const state = await job.getState();
  if (state === 'completed') {
    
    
    
    const result = job.returnvalue as ExportJobResult;
    return { status: state, downloadUrl: await getDownloadUrl(result.storageKey, result.fileName) };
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
        ...(filters.method !== undefined ? { method: filters.method } : {}),
      });
    case 'AGING_REPORT':
      return getAgingReport(istanbulDbDate(new Date()), filters.branchId);
    case 'CASH_FLOW':
      return getCashFlowProjection(istanbulDbDate(new Date()), filters.branchId);
    case 'STAFF_PERFORMANCE':
      return getStaffPerformance(new Date(filters.dateFrom as string), new Date(filters.dateTo as string), filters.branchId);
    case 'MONTHLY_SUMMARY': {
      const { start, end } = monthlySummaryRange(new Date(filters.dateFrom as string), new Date(filters.dateTo as string));
      return getMonthlySummary(start, end, {
        ...(filters.branchId !== undefined ? { branchId: filters.branchId } : {}),
        ...(filters.staffId !== undefined ? { staffId: filters.staffId } : {}),
      });
    }
  }
};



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



const metaFor = (data: ExportJobData, lookups: ReportLookups, now: Date): ReportDocument['meta'] => {
  const f = data.filters;
  const scope = [
    f.branchId ? (lookups.branchName(f.branchId) ?? 'Bilinmeyen şube') : 'Tüm şubeler',
    ...(f.staffId ? [lookups.staffName(f.staffId) ?? 'Bilinmeyen personel'] : []),
    ...(f.method ? [PAYMENT_METHOD_NAMES[f.method] ?? f.method] : []),
  ].join(' · ');
  return [
    f.dateFrom && f.dateTo
      ? { label: 'Dönem', value: `${formatDateTr(new Date(f.dateFrom))} – ${formatDateTr(new Date(f.dateTo))}` }
      : { label: 'Tarih', value: `${formatDateTr(now)} itibarıyla` },
    { label: 'Kapsam', value: scope },
    { label: 'Oluşturulma', value: GENERATED_AT.format(now) },
  ];
};


const fileNameFor = (data: ExportJobData, now: Date): string => {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Istanbul' }).format(now); 
  return `${REPORT_TYPE_LABELS[data.reportType].replace(/\
};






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




export const runExport = async (data: ExportJobData, jobId: string, now: Date = new Date()): Promise<ExportJobResult> => {
  const { buffer, fileName, contentType } = await renderExport(data, now);

  
  
  
  
  
  
  const storageKey = `exports/${data.requestedById}/${jobId}.${EXTENSION_FOR_FORMAT[data.format]}`;

  await uploadBuffer(storageKey, buffer, contentType);
  const downloadUrl = await getDownloadUrl(storageKey, fileName);

  return { downloadUrl, storageKey, fileName };
};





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
