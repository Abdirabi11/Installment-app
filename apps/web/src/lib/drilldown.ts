'use client';

import {
  EXECUTIVE_OVERDUE_BUCKETS,
  fileHealthSchema,
  receivableTypeSchema,
  type ExecutiveOverdueBucket,
  type FileHealthInput,
  type ReceivableTypeInput,
} from '@alacak-takip/shared';
import { useRouter, useSearchParams } from 'next/navigation';
import { useMemo } from 'react';

// Dashboard drill-down: the chart segments link to /files and /collections
// with these filters in the URL; the list pages read them back from there.
// The link builders and the reader live together so both sides always
// speak the same URL.

export const AGING_LABELS: Record<ExecutiveOverdueBucket, string> = {
  EARLY: '1–7 gün',
  FOLLOW_UP: '8–30 gün',
  SERIOUS: '31–60 gün',
  CRITICAL: '61–90 gün',
  LEGAL_CANDIDATE: '90+ gün',
};
export const HEALTH_LABELS: Record<FileHealthInput, string> = { ON_TIME: 'Zamanında', OVERDUE: 'Gecikmede' };

// dueDateFrom/dueDateTo travel together: one window, one chip.
export type Drilldown = {
  health?: FileHealthInput;
  agingBucket?: ExecutiveOverdueBucket;
  staffId?: string;
  type?: ReceivableTypeInput; // Alacak Türü
  dueDateFrom?: string;
  dueDateTo?: string;
};
type DrilldownKey = keyof Drilldown;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

const query = (params: Record<string, string | undefined>): string => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
  return q.toString();
};

// Active files, optionally overdue / in an aging bucket / in a branch /
// assigned to one person.
// type: the Alacak Türü the chart shows (§4) — every dashboard link carries it.
export const filesHref = (p: { health?: FileHealthInput; agingBucket?: ExecutiveOverdueBucket; branchId?: string; staffId?: string; type?: ReceivableTypeInput | undefined }): string =>
  `/files?${query({ status: 'ACTIVE', health: p.agingBucket ? 'OVERDUE' : p.health, agingBucket: p.agingBucket, branchId: p.branchId, staffId: p.staffId, type: p.type })}`;

// §30 aging report row → the customers behind it (customer list filtered
// by the row's bucket, branch and Alacak Türü).
export const agingCustomersHref = (row: Record<string, unknown>, type?: ReceivableTypeInput): string => {
  const bucket = typeof row['bucket'] === 'string' ? row['bucket'] : undefined;
  const branchId = typeof row['branchId'] === 'string' ? row['branchId'] : undefined;
  return `/customers?${query({ agingBucket: bucket, branchId, type })}`;
};

// Non-cancelled payments, optionally in a date window / branch / posted by
// one person — the same set the dashboard's collection figures sum.
export const collectionsHref = (p: { dateFrom?: string; dateTo?: string; branchId?: string; staffId?: string; type?: ReceivableTypeInput | undefined }): string =>
  `/collections?${query({ cancelled: 'false', dateFrom: p.dateFrom, dateTo: p.dateTo, branchId: p.branchId, staffId: p.staffId, type: p.type })}`;

// Active files still owing on an installment whose effective due date
// (§8.1) falls in [dueDateFrom, dueDateTo] — the month outlook's definition
// (file.service dueWindowFilters), so a bar opens exactly what it sums.
export const filesDueHref = (p: { dueDateFrom: string; dueDateTo: string; type?: ReceivableTypeInput | undefined }): string =>
  `/files?${query({ status: 'ACTIVE', dueDateFrom: p.dueDateFrom, dueDateTo: p.dueDateTo, type: p.type })}`;

// Active files of one Alacak Türü — exactly the files a slice of the
// dashboard's Tedavi / Ortodonti split counts (its activeFileCount).
export const filesByTypeHref = (type: ReceivableTypeInput): string => `/files?${query({ status: 'ACTIVE', type })}`;

// "2026-10-12" → "2026-10-11" (calendar arithmetic in UTC, no time zone).
const dayBefore = (ymd: string): string => {
  const [y = 1970, m = 1, d = 1] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
};

// "Bu Ay Geciken": owed on a day of this month before asOf (today's dues are
// not late yet). On the 1st there is no such day — no link.
export const monthOutlookMissedHref = (month: string, asOf: string, type?: ReceivableTypeInput): string | undefined => {
  const dueDateFrom = `${month}-01`;
  const dueDateTo = dayBefore(asOf);
  return dueDateTo < dueDateFrom ? undefined : filesDueHref({ dueDateFrom, dueDateTo, type });
};

// "Gelecek Ay Beklenen": owed on any day of next month (domain
// monthOutlookWindow: nextMonthStart … nextMonthEnd).
export const monthOutlookExpectedHref = (nextMonth: string, type?: ReceivableTypeInput): string => {
  const { dateFrom, dateTo } = monthRange(nextMonth);
  return filesDueHref({ dueDateFrom: dateFrom, dueDateTo: dateTo, type });
};

// "2026-09" → the first and last day of that month.
export const monthRange = (yearMonth: string): { dateFrom: string; dateTo: string } => {
  const [y = 1970, m = 1] = yearMonth.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { dateFrom: `${yearMonth}-01`, dateTo: `${yearMonth}-${String(last).padStart(2, '0')}` };
};

// The list pages' side: health / agingBucket / staffId / type / due window from the URL
// (malformed values are ignored), and a way to drop one.
export const useDrilldown = () => {
  const router = useRouter();
  const searchParams = useSearchParams();
  const drilldown = useMemo<Drilldown>(() => {
    const out: Drilldown = {};
    const health = searchParams.get('health');
    const bucket = searchParams.get('agingBucket');
    const staffId = searchParams.get('staffId');
    if (health && (fileHealthSchema.options as readonly string[]).includes(health)) out.health = health as FileHealthInput;
    if (bucket && (EXECUTIVE_OVERDUE_BUCKETS as readonly string[]).includes(bucket)) out.agingBucket = bucket as ExecutiveOverdueBucket;
    if (staffId && UUID.test(staffId)) out.staffId = staffId;
    const type = receivableTypeSchema.safeParse(searchParams.get('type'));
    if (type.success) out.type = type.data;
    // The window only as a pair; the API refuses a malformed or reversed one.
    const dueDateFrom = searchParams.get('dueDateFrom');
    const dueDateTo = searchParams.get('dueDateTo');
    if (dueDateFrom && dueDateTo && ISO_DAY.test(dueDateFrom) && ISO_DAY.test(dueDateTo) && dueDateFrom <= dueDateTo) {
      out.dueDateFrom = dueDateFrom;
      out.dueDateTo = dueDateTo;
    }
    return out;
  }, [searchParams]);

  const clear = (key: DrilldownKey): void => {
    const params = new URLSearchParams(searchParams.toString());
    params.delete(key);
    if (key === 'health') params.delete('agingBucket'); // a bucket only exists within "overdue"
    if (key === 'dueDateFrom' || key === 'dueDateTo') {
      params.delete('dueDateFrom');
      params.delete('dueDateTo');
    }
    router.replace(params.size > 0 ? `?${params.toString()}` : '?', { scroll: false });
  };
  return { drilldown, clear };
};
