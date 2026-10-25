import { useQuery } from '@tanstack/react-query';

import { apiClient } from './api-client';




export type BranchOption = { id: string; code: string; name: string; isActive: boolean };
export type StaffOption = { id: string; fullName: string; role: 'COLLECTION_AGENT' | 'BRANCH_MANAGER'; branchId: string | null; isActive: boolean };

const FIVE_MINUTES = 5 * 60_000;

export const useBranchOptions = (enabled = true) =>
  useQuery({
    queryKey: ['lookups', 'branches'],
    queryFn: async () => (await apiClient.get<{ items: BranchOption[] }>('/lookups/branches')).data.items,
    staleTime: FIVE_MINUTES,
    enabled,
  });

export const useStaffOptions = (enabled = true) =>
  useQuery({
    queryKey: ['lookups', 'staff'],
    queryFn: async () => (await apiClient.get<{ items: StaffOption[] }>('/lookups/staff')).data.items,
    staleTime: FIVE_MINUTES,
    enabled,
  });


export const useLookupNames = () => {
  const branches = useBranchOptions();
  const staff = useStaffOptions();
  return {
    branchName: (id: string | null | undefined): string | null => (id ? (branches.data?.find((b) => b.id === id)?.name ?? null) : null),
    staffName: (id: string | null | undefined): string | null => (id ? (staff.data?.find((s) => s.id === id)?.fullName ?? null) : null),
  };
};
