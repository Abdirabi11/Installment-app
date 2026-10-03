import { z } from 'zod';

// GET /dashboard/executive — the owner / general-manager summary. Optional
// window for the period figures (collected, due-in-period); defaults to
// month-to-date server-side, like the dashboard.
export const executiveSummaryQuerySchema = z
  .object({
    dateFrom: z.coerce.date().optional(),
    dateTo: z.coerce.date().optional(),
  })
  .refine((q) => !q.dateFrom || !q.dateTo || q.dateFrom <= q.dateTo, {
    message: 'dateFrom must not be after dateTo',
    path: ['dateFrom'],
  });
export type ExecutiveSummaryQueryInput = z.infer<typeof executiveSummaryQuerySchema>;

// Overdue ageing groups (domain DEFAULT_AGING_BUCKETS).
export const EXECUTIVE_OVERDUE_BUCKETS = ['EARLY', 'FOLLOW_UP', 'SERIOUS', 'CRITICAL', 'LEGAL_CANDIDATE'] as const;
export type ExecutiveOverdueBucket = (typeof EXECUTIVE_OVERDUE_BUCKETS)[number];

// Money: minor-unit (kuruş) decimal strings, TRY. Ratios: integer basis
// points (10000 = 100%), null when the denominator is zero — "no data",
// never a fake 0% or 100%.
export type ExecutiveFigures = {
  // null on the all-branches total.
  branchId: string | null;
  branchName: string | null;
  activeFileCount: number;
  overdueFileCount: number;
  // Active portfolio: totalDebt = settled + notYetDue + overdue, exactly.
  totalDebt: string;
  settled: string;
  notYetDue: string;
  overdue: string;
  overdueByBucket: Record<ExecutiveOverdueBucket, string>;
  // Period figures.
  collectedInPeriod: string;
  dueInPeriod: string;
  paidOfDueInPeriod: string;
  // Derived.
  settledBps: number | null; // settled / totalDebt
  overdueShareBps: number | null; // overdue / (notYetDue + overdue)
  periodCollectionBps: number | null; // paidOfDueInPeriod / dueInPeriod
};

export type ExecutiveBranchFigures = ExecutiveFigures & { branchId: string; branchName: string; rank: number };

export type ExecutiveSummary = {
  asOf: string; // YYYY-MM-DD
  dateFrom: string;
  dateTo: string;
  total: ExecutiveFigures;
  // Best performer first (see rankBranches in @alacak-takip/domain).
  branches: ExecutiveBranchFigures[];
  // Still-unpaid, not-yet-overdue installments by days until due.
  upcoming: { due0To30: string; due31To60: string; due61To90: string; due90Plus: string };
  // Cash collected per calendar month, oldest first, current month last.
  monthlyCollections: { month: string; amount: string }[]; // month: YYYY-MM
};

// GET /dashboard/executive/collections-daily?month=YYYY-MM — the in-place
// drill-down behind one bar of the six-month collections chart.
export const executiveDailyCollectionsQuerySchema = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'month must be YYYY-MM'),
});
export type ExecutiveDailyCollectionsQueryInput = z.infer<typeof executiveDailyCollectionsQuerySchema>;

export type ExecutiveDailyCollections = {
  month: string; // YYYY-MM, echoed
  asOf: string; // YYYY-MM-DD — days after it have not happened yet
  total: string; // kuruş, TRY; = sum of days[].amount
  // Every calendar day of the month, first to last, zero-filled.
  days: { date: string; amount: string; count: number }[];
};
