import type {
  AgingDrillThroughQueryInput,
  BranchOnlyFilterInput,
  BranchPerformanceQueryInput,
  CollectionReportQueryInput,
  DebtAdjustmentReportQueryInput,
  ExportJobIdParamInput,
  FinancialSummaryQueryInput,
  MonthlySummaryQueryInput,
  RequestExportInput,
  StaffPerformanceQueryInput,
} from '@alacak-takip/shared';
import type { Request, Response } from 'express';

import { getExportStatus, requestExport } from '../exports/export.service.js';
import { UnauthorizedError } from '../security/errors.js';
import {
  getAgingDrillThroughView,
  getAgingReportView,
  getBranchPerformanceView,
  getOverdueClassesView,
  getCashFlowProjectionView,
  getCollectionReportView,
  getDebtAdjustmentReportView,
  getFinancialSummaryReport,
  getMonthlySummaryView,
  getStaffPerformanceView,
} from '../services/report.service.js';

const requireAuth = (req: Request) => {
  if (!req.auth) {
    throw new UnauthorizedError('Authentication required');
  }
  return req.auth;
};

export const getFinancialSummaryHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const query = req.query as unknown as FinancialSummaryQueryInput;
  res.status(200).json(await getFinancialSummaryReport(auth, query));
};

export const getCollectionReportHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const query = req.query as unknown as CollectionReportQueryInput;
  res.status(200).json(await getCollectionReportView(auth, query));
};

export const getAgingReportHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const query = req.query as unknown as BranchOnlyFilterInput;
  res.status(200).json(await getAgingReportView(auth, query));
};

export const getAgingDrillThroughHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const query = req.query as unknown as AgingDrillThroughQueryInput;
  res.status(200).json(await getAgingDrillThroughView(auth, query));
};

export const getCashFlowHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const query = req.query as unknown as BranchOnlyFilterInput;
  res.status(200).json(await getCashFlowProjectionView(auth, query));
};

export const getStaffPerformanceHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const query = req.query as unknown as StaffPerformanceQueryInput;
  res.status(200).json(await getStaffPerformanceView(auth, query));
};

export const getMonthlySummaryHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const query = req.query as unknown as MonthlySummaryQueryInput;
  res.status(200).json(await getMonthlySummaryView(auth, query));
};

// §16 — "the endpoint returns 202 with a job id".
export const requestExportHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const input = req.body as RequestExportInput;
  const result = await requestExport(auth, input);
  res.status(202).json(result);
};

export const getExportStatusHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const { jobId } = req.params as unknown as ExportJobIdParamInput;
  res.status(200).json(await getExportStatus(auth, jobId));
};

export const getDebtAdjustmentReportHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  res.status(200).json(await getDebtAdjustmentReportView(auth, req.query as unknown as DebtAdjustmentReportQueryInput));
};

export const getBranchPerformanceHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  res.status(200).json(await getBranchPerformanceView(auth, req.query as unknown as BranchPerformanceQueryInput));
};

export const getOverdueClassesHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  res.status(200).json(await getOverdueClassesView(auth, req.query as unknown as BranchOnlyFilterInput));
};
