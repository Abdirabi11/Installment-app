import { z } from 'zod';

import type { ReceivableTypeInput } from './file.js';

// Not receivableTypeSchema from file.ts: file.ts imports this module (the
// aging buckets), so a value import back would be circular. Same values.
const receivableTypeSchema = z.enum(['TEDAVI', 'ORTODONTI']) satisfies z.ZodType<ReceivableTypeInput>;

// GET /dashboard/executive — the owner / general-manager summary. Optional
// window for the period figures (collected, due-in-period); defaults to
// month-to-date server-side, like the dashboard.
export const executiveSummaryQuerySchema = z
  .object({
    dateFrom: z.coerce.date().optional(),
    dateTo: z.coerce.date().optional(),
    // §4 ALACAK TÜRÜ: every figure, chart and list of the summary for one type.
    receivableType: receivableTypeSchema.optional(),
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
  // The branch the whole summary is limited to: a branch manager's own
  // branch, null for GENERAL_MANAGER / ACCOUNTING (every branch).
  scopeBranchId: string | null;
  asOf: string; // YYYY-MM-DD
  dateFrom: string;
  dateTo: string;
  total: ExecutiveFigures;
  // Best performer first (see rankBranches in @alacak-takip/domain).
  branches: ExecutiveBranchFigures[];
  // Still-unpaid, not-yet-overdue installments by days until due.
  upcoming: { due0To30: string; due31To60: string; due61To90: string; due90Plus: string };
  // Per calendar month, oldest first, current month last (month: YYYY-MM).
  // The current month runs to asOf, so with the default month-to-date
  // window its figures equal total.collectedInPeriod / dueInPeriod /
  // paidOfDueInPeriod.
  monthlyCollections: ExecutiveMonth[];
  // Most cash collected first (rankPersonnel in @alacak-takip/domain).
  personnelPerformance: ExecutivePersonnel[];
  // The month outlook bar chart. Always the calendar month of asOf and the
  // one after it — the dateFrom/dateTo filter does not move it.
  monthOutlook: ExecutiveMonthOutlook;
  // The active portfolio split by Alacak Türü, one entry per type (Tedavi
  // first), over the same scope and snapshot as `total`: the slices add up
  // to total.activeFileCount, total.totalDebt and notYetDue + overdue.
  receivableTypeSplit: ExecutiveTypeSlice[];
  // The type filter applied (null: both types).
  receivableType: ReceivableTypeInput | null;
  // The dashboard's "Karşılaştır" view: the same figures per type, from
  // the same query (GROUPING SETS on the file type). Money adds up to
  // `total`, `upcoming`, each month and the month outlook exactly.
  byType: Record<ReceivableTypeInput, ExecutiveTypeFigures>;
};

export type ExecutiveTypeFigures = {
  total: ExecutiveFigures;
  upcoming: { due0To30: string; due31To60: string; due61To90: string; due90Plus: string };
  monthlyCollections: ExecutiveMonth[];
  monthOutlook: Pick<ExecutiveMonthOutlook, 'collectedThisMonth' | 'missedThisMonth' | 'expectedNextMonth'>;
};

export type ExecutiveTypeSlice = {
  type: ReceivableTypeInput;
  activeFileCount: number; // ACTIVE files of this type
  totalDebt: string; // Σ their totalAmount (kuruş)
  outstanding: string; // open balance of their ACTIVE plans (kuruş)
  outstandingShareBps: number | null; // outstanding / Σ outstanding; null when nothing is open
};

export type ExecutiveMonthOutlook = {
  month: string; // YYYY-MM, asOf's month
  nextMonth: string; // YYYY-MM
  collectedThisMonth: string; // Bu Ay Tahsil Edilen: cash in from the 1st to asOf (non-cancelled, by paidAt)
  missedThisMonth: string; // Bu Ay Geciken: still unpaid, effective due date this month before asOf (§8.1)
  expectedNextMonth: string; // Gelecek Ay Beklenen: still unpaid, effective due date next month (§8.1)
};

export type ExecutivePersonnel = {
  staffId: string;
  name: string;
  rank: number;
  collectedInPeriod: string; // cash they posted in the period (as /collections?staffId)
  activeFiles: number; // ACTIVE files assigned to them (as /files?staffId)
  overdueFiles: number; // of those, with an overdue installment
  overdueRateBps: number | null; // overdueFiles / activeFiles; null with no files
};

export type ExecutiveMonth = {
  month: string;
  amount: string; // cash collected that month (non-cancelled, by paidAt)
  dueInMonth: string; // installments due that month (same rule as dueInPeriod)
  paidOfDueInMonth: string; // what has been paid on those installments
};
