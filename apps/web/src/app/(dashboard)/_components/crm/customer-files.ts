'use client';

import { useQuery } from '@tanstack/react-query';

import { searchFiles } from '@/lib/file-api';

// The customer's ACTIVE files (scoped server-side to what the user may see).
export const useActiveFiles = (customerId: string | undefined) =>
  useQuery({
    queryKey: ['files', { customerId, status: 'ACTIVE', purpose: 'crm' }],
    queryFn: () => searchFiles({ customerId: customerId ?? '', status: 'ACTIVE', pageSize: 100 }),
    enabled: !!customerId,
  });
