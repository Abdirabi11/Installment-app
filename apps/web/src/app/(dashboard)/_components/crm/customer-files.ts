'use client';

import { useQuery } from '@tanstack/react-query';

import { searchFiles } from '@/lib/file-api';


export const useActiveFiles = (customerId: string | undefined) =>
  useQuery({
    queryKey: ['files', { customerId, status: 'ACTIVE', purpose: 'crm' }],
    queryFn: () => searchFiles({ customerId: customerId ?? '', status: 'ACTIVE', pageSize: 100 }),
    enabled: !!customerId,
  });
