import type { ExportFormatInput, PaymentMethodInput, ReportTypeInput } from '@alacak-takip/shared';








export type ReportRow = Record<string, unknown>;

export type ReportFilters = {
  dateFrom?: string;
  dateTo?: string;
  branchId?: string;
  staffId?: string;
  method?: PaymentMethodInput;
};

export type RequestExportInput = {
  reportType: ReportTypeInput;
  format: ExportFormatInput;
  dateFrom?: string;
  dateTo?: string;
  branchId?: string;
  staffId?: string;
};

export type RequestExportResult = { jobId: string };
export type ExportStatusResult = { status: string; downloadUrl?: string };


export type ExportReadyPayload = {
  jobId: string;
  reportType: ReportTypeInput;
  format: ExportFormatInput;
  downloadUrl: string;
};




export type AgingDrillThroughRow = {
  installmentId: string;
  fileId: string;
  customerId: string;
  customerName: string;
  dueDate: string;
  daysOverdue: number;
  overdueAmount: string; 
};

export type AgingDrillThroughPage = {
  items: AgingDrillThroughRow[];
  total: number;
  page: number;
  pageSize: number;
};
