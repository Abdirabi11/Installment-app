import type { FileStatusInput, LegalStatusInput, ReceivableTypeInput } from '@alacak-takip/shared';
import type { Drilldown } from './drilldown';
import type { ListFilterParams } from './list-filters';




export type ReceivableFileItem = {
  id: string;
  fileNo: string;
  customerId: string;
  customerName: string; 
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
