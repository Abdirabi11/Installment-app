import { z } from 'zod';

import type { ReceivableTypeInput } from './file.js';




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


export const EXECUTIVE_OVERDUE_BUCKETS = ['EARLY', 'FOLLOW_UP', 'SERIOUS', 'CRITICAL', 'LEGAL_CANDIDATE'] as const;
export type ExecutiveOverdueBucket = (typeof EXECUTIVE_OVERDUE_BUCKETS)[number];




export type ExecutiveFigures = {
  
  branchId: string | null;
  branchName: string | null;
  activeFileCount: number;
  overdueFileCount: number;
  
  totalDebt: string;
  settled: string;
  notYetDue: string;
  overdue: string;
  overdueByBucket: Record<ExecutiveOverdueBucket, string>;
  
  collectedInPeriod: string;
  dueInPeriod: string;
  paidOfDueInPeriod: string;
  
  settledBps: number | null; 
  overdueShareBps: number | null; 
  periodCollectionBps: number | null; 
};

export type ExecutiveBranchFigures = ExecutiveFigures & { branchId: string; branchName: string; rank: number };

export type ExecutiveSummary = {
  
  
  scopeBranchId: string | null;
  asOf: string; 
  dateFrom: string;
  dateTo: string;
  total: ExecutiveFigures;
  
  branches: ExecutiveBranchFigures[];
  
  upcoming: { due0To30: string; due31To60: string; due61To90: string; due90Plus: string };
  
  
  
  
  monthlyCollections: ExecutiveMonth[];
  
  personnelPerformance: ExecutivePersonnel[];
  
  
  monthOutlook: ExecutiveMonthOutlook;
  
  
  
  receivableTypeSplit: ExecutiveTypeSlice[];
};

export type ExecutiveTypeSlice = {
  type: ReceivableTypeInput;
  activeFileCount: number; 
  totalDebt: string; 
  outstanding: string; 
  outstandingShareBps: number | null; 
};

export type ExecutiveMonthOutlook = {
  month: string; 
  nextMonth: string; 
  collectedThisMonth: string; 
  missedThisMonth: string; 
  expectedNextMonth: string; 
};

export type ExecutivePersonnel = {
  staffId: string;
  name: string;
  rank: number;
  collectedInPeriod: string; 
  activeFiles: number; 
  overdueFiles: number; 
  overdueRateBps: number | null; 
};

export type ExecutiveMonth = {
  month: string;
  amount: string; 
  dueInMonth: string; 
  paidOfDueInMonth: string; 
};
