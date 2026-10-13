import type { FileStatusInput, LegalStatusInput, ReceivableTypeInput } from '@alacak-takip/shared';
import type { Drilldown } from './drilldown';
import type { ListFilterParams } from './list-filters';

// Mirrors packages/api/src/services/file.service.ts's ReceivableFileDto —
// totalAmount/downPayment are bigint minor units (kuruş) serialized as
// decimal strings, same convention as dashboard-types.ts's DashboardKpis.
export type ReceivableFileItem = {
  id: string;
  fileNo: string;
  customerId: string;
  customerName: string; // Hasta Adı
  branchId: string;
  assignedUserId: string | null;
  type: ReceivableTypeInput;
  description: string | null;
  currency: string;
  totalAmount: string;
  downPayment: string;
  status: FileStatusInput;
  legalStatus: LegalStatusInput;
  openedAt: string;
  closedAt: string | null;
};

export type FileSearchResult = {
  items: ReceivableFileItem[];
  total: number;
  page: number;
  pageSize: number;
};

export type FileSearchParams = ListFilterParams & Drilldown & {
  q?: string;
  status?: FileStatusInput;
  legalStatus?: LegalStatusInput;
  branchId?: string;
  customerId?: string;
  page?: number;
  pageSize?: number;
};
