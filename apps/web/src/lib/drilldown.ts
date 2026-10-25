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






export const AGING_LABELS: Record<ExecutiveOverdueBucket, string> = {
  EARLY: '1–7 gün',
  FOLLOW_UP: '8–30 gün',
  SERIOUS: '31–60 gün',
  CRITICAL: '61–90 gün',
  LEGAL_CANDIDATE: '90+ gün',
};
export const HEALTH_LABELS: Record<FileHealthInput, string> = { ON_TIME: 'Zamanında', OVERDUE: 'Gecikmede' };


export type Drilldown = {
  health?: FileHealthInput;
  agingBucket?: ExecutiveOverdueBucket;
  staffId?: string;
  type?: ReceivableTypeInput; 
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



export const filesHref = (p: { health?: FileHealthInput; agingBucket?: ExecutiveOverdueBucket; branchId?: string; staffId?: string }): string =>
  `/files?${query({ status: 'ACTIVE', health: p.agingBucket ? 'OVERDUE' : p.health, agingBucket: p.agingBucket, branchId: p.branchId, staffId: p.staffId })}`;



export const collectionsHref = (p: { dateFrom?: string; dateTo?: string; branchId?: string; staffId?: string }): string =>
  `/collections?${query({ cancelled: 'false', dateFrom: p.dateFrom, dateTo: p.dateTo, branchId: p.branchId, staffId: p.staffId })}`;




export const filesDueHref = (p: { dueDateFrom: string; dueDateTo: string }): string =>
  `/files?${query({ status: 'ACTIVE', dueDateFrom: p.dueDateFrom, dueDateTo: p.dueDateTo })}`;



export const filesByTypeHref = (type: ReceivableTypeInput): string => `/files?${query({ status: 'ACTIVE', type })}`;


const dayBefore = (ymd: string): string => {
  const [y = 1970, m = 1, d = 1] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
};



export const monthOutlookMissedHref = (month: string, asOf: string): string | undefined => {
  const dueDateFrom = `${month}-01`;
  const dueDateTo = dayBefore(asOf);
  return dueDateTo < dueDateFrom ? undefined : filesDueHref({ dueDateFrom, dueDateTo });
};



export const monthOutlookExpectedHref = (nextMonth: string): string => {
  const { dateFrom, dateTo } = monthRange(nextMonth);
  return filesDueHref({ dueDateFrom: dateFrom, dueDateTo: dateTo });
};


export const monthRange = (yearMonth: string): { dateFrom: string; dateTo: string } => {
  const [y = 1970, m = 1] = yearMonth.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { dateFrom: `${yearMonth}-01`, dateTo: `${yearMonth}-${String(last).padStart(2, '0')}` };
};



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
    if (key === 'health') params.delete('agingBucket'); 
    if (key === 'dueDateFrom' || key === 'dueDateTo') {
      params.delete('dueDateFrom');
      params.delete('dueDateTo');
    }
    router.replace(params.size > 0 ? `?${params.toString()}` : '?', { scroll: false });
  };
  return { drilldown, clear };
};
