import {
  agingDrillThroughQuerySchema,
  branchOnlyFilterSchema,
  collectionReportQuerySchema,
  exportJobIdParamSchema,
  financialSummaryQuerySchema,
  monthlySummaryQuerySchema,
  requestExportSchema,
  staffPerformanceQuerySchema,
} from '@alacak-takip/shared';
import { Router, type Router as RouterType } from 'express';

import {
  getAgingDrillThroughHandler,
  getAgingReportHandler,
  getCashFlowHandler,
  getCollectionReportHandler,
  getExportStatusHandler,
  getFinancialSummaryHandler,
  getMonthlySummaryHandler,
  getStaffPerformanceHandler,
  requestExportHandler,
} from '../handlers/report.handlers.js';
import { authMiddleware } from '../middlewares/auth.middleware.js';
import { idempotencyMiddleware } from '../middlewares/idempotency.middleware.js';
import { globalApiRateLimiter, reportRateLimiter } from '../middlewares/rateLimit.middleware.js';
import { rbacMiddleware } from '../middlewares/rbac.middleware.js';
import { validate } from '../middlewares/validate.middleware.js';

export const reportRouter: RouterType = Router();

reportRouter.get(
  '/reports/financial-summary',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('VIEW_REPORTS'),
  validate({ query: financialSummaryQuerySchema }),
  getFinancialSummaryHandler,
);

reportRouter.get(
  '/reports/collections',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('VIEW_REPORTS'),
  validate({ query: collectionReportQuerySchema }),
  getCollectionReportHandler,
);

reportRouter.get(
  '/reports/aging',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('VIEW_REPORTS'),
  validate({ query: branchOnlyFilterSchema }),
  getAgingReportHandler,
);

// §30 — "drill-through per row": the individual installments behind one
// branch+bucket cell of the aging report above.
reportRouter.get(
  '/reports/aging/drill-through',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('VIEW_REPORTS'),
  validate({ query: agingDrillThroughQuerySchema }),
  getAgingDrillThroughHandler,
);

reportRouter.get(
  '/reports/cash-flow',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('VIEW_REPORTS'),
  validate({ query: branchOnlyFilterSchema }),
  getCashFlowHandler,
);

reportRouter.get(
  '/reports/staff-performance',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('VIEW_REPORTS'),
  validate({ query: staffPerformanceQuerySchema }),
  getStaffPerformanceHandler,
);

// Aylık Özet: billed / collected / uncollected per calendar month.
reportRouter.get(
  '/reports/monthly-summary',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('VIEW_REPORTS'),
  validate({ query: monthlySummaryQuerySchema }),
  getMonthlySummaryHandler,
);

// §6.4 — "Report generation — 10 per hour per user, queued". Applied only to
// the export endpoints (the live report endpoints above run synchronously
// against the same SQL and stay under globalApiRateLimiter like any other
// read).
reportRouter.post(
  '/reports/exports',
  authMiddleware,
  reportRateLimiter,
  rbacMiddleware('EXPORT_REPORT'),
  idempotencyMiddleware,
  validate({ body: requestExportSchema }),
  requestExportHandler,
);

reportRouter.get(
  '/reports/exports/:jobId',
  authMiddleware,
  globalApiRateLimiter,
  rbacMiddleware('EXPORT_REPORT'),
  validate({ params: exportJobIdParamSchema }),
  getExportStatusHandler,
);
