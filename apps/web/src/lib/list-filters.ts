'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { useMemo } from 'react';

// branchId / dateFrom / dateTo (YYYY-MM-DD, whole days) on the five main
// lists, kept in the URL so a filtered view survives a reload and can be
// shared. The API intersects branchId with the caller's own scope (§13.1).
export type ListFilterParams = { branchId?: string; dateFrom?: string; dateTo?: string };
type Key = keyof ListFilterParams;
const KEYS: readonly Key[] = ['branchId', 'dateFrom', 'dateTo'];
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

const read = (params: URLSearchParams): ListFilterParams => {
  const out: ListFilterParams = {};
  const branchId = params.get('branchId');
  const dateFrom = params.get('dateFrom');
  const dateTo = params.get('dateTo');
  if (branchId) out.branchId = branchId;
  // A hand-edited URL with a malformed date is ignored, not sent to the API.
  if (dateFrom && ISO_DAY.test(dateFrom)) out.dateFrom = dateFrom;
  if (dateTo && ISO_DAY.test(dateTo)) out.dateTo = dateTo;
  return out;
};

export const useListFilters = (onChange?: () => void) => {
  const router = useRouter();
  const searchParams = useSearchParams();
  const filters = useMemo(() => read(searchParams), [searchParams]);

  const setFilters = (patch: Partial<Record<Key, string>>): void => {
    const params = new URLSearchParams(searchParams.toString());
    for (const key of KEYS) {
      if (!(key in patch)) continue;
      const value = patch[key];
      if (value) params.set(key, value);
      else params.delete(key);
    }
    router.replace(params.size > 0 ? `?${params.toString()}` : '?', { scroll: false });
    onChange?.(); // e.g. back to page 1
  };

  const rangeInvalid = filters.dateFrom !== undefined && filters.dateTo !== undefined && filters.dateFrom > filters.dateTo;
  const active = KEYS.some((k) => filters[k] !== undefined);
  return { filters, setFilters, rangeInvalid, active };
};
