'use client';

import { EXECUTIVE_OVERDUE_BUCKETS, fileHealthSchema, type ExecutiveOverdueBucket, type FileHealthInput } from '@alacak-takip/shared';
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

export type Drilldown = { health?: FileHealthInput; agingBucket?: ExecutiveOverdueBucket; staffId?: string };
type DrilldownKey = keyof Drilldown;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const query = (params: Record<string, string | undefined>): string => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
  return q.toString();
};

// Active files, optionally overdue / in an aging bucket / in a branch /
// assigned to one person.
export const filesHref = (p: { health?: FileHealthInput; agingBucket?: ExecutiveOverdueBucket; branchId?: string; staffId?: string }): string =>
  `/files?${query({ status: 'ACTIVE', health: p.agingBucket ? 'OVERDUE' : p.health, agingBucket: p.agingBucket, branchId: p.branchId, staffId: p.staffId })}`;

// Non-cancelled payments, optionally in a date window / branch / posted by
// one person — the same set the dashboard's collection figures sum.
export const collectionsHref = (p: { dateFrom?: string; dateTo?: string; branchId?: string; staffId?: string }): string =>
  `/collections?${query({ cancelled: 'false', dateFrom: p.dateFrom, dateTo: p.dateTo, branchId: p.branchId, staffId: p.staffId })}`;

// "2026-09" → the first and last day of that month.
export const monthRange = (yearMonth: string): { dateFrom: string; dateTo: string } => {
  const [y = 1970, m = 1] = yearMonth.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { dateFrom: `${yearMonth}-01`, dateTo: `${yearMonth}-${String(last).padStart(2, '0')}` };
};

// The list pages' side: health / agingBucket / staffId from the URL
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
    return out;
  }, [searchParams]);

  const clear = (key: DrilldownKey): void => {
    const params = new URLSearchParams(searchParams.toString());
    params.delete(key);
    if (key === 'health') params.delete('agingBucket'); // a bucket only exists within "overdue"
    router.replace(params.size > 0 ? `?${params.toString()}` : '?', { scroll: false });
  };
  return { drilldown, clear };
};
