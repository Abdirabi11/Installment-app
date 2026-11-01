import type { ExportFormatInput, PaymentMethodInput, ReceivableTypeInput, ReportTypeInput } from '@alacak-takip/shared';

// Every live report endpoint (report.service.ts) returns a flat array of
// rows with different keys per report type — the backend's own export
// renderer (exports/renderers.ts) treats this the same way: "one
// column-from-keys renderer covers all of them... bespoke per-report
// layouts is a presentation-polish concern the sprint didn't ask for." The
// frontend's live preview table mirrors that same decision rather than
// hand-building five bespoke table components.
export type ReportRow = Record<string, unknown>;

export type ReportFilters = {
  dateFrom?: string;
  dateTo?: string;
  branchId?: string;
  staffId?: string;
  method?: PaymentMethodInput;
  // §4 ALACAK TÜRÜ — every report, and its export.
  receivableType?: ReceivableTypeInput;
};

export type RequestExportInput = {
  reportType: ReportTypeInput;
  format: ExportFormatInput;
  dateFrom?: string;
  dateTo?: string;
  branchId?: string;
  staffId?: string;
  method?: PaymentMethodInput;
  receivableType?: ReceivableTypeInput;
};

export type RequestExportResult = { jobId: string };
export type ExportStatusResult = { status: string; downloadUrl?: string };

// Mirrors ExportReadyEvent (packages/api/src/exports/export.service.ts).
export type ExportReadyPayload = {
  jobId: string;
  reportType: ReportTypeInput;
  format: ExportFormatInput;
  downloadUrl: string;
};

// Mirrors AgingDrillThroughPage (packages/api/src/repositories/sql/
// reports.repository.ts) — one page of the installments behind one
// branch+bucket cell of the aging report, most overdue first.
export type AgingDrillThroughRow = {
  installmentId: string;
  fileId: string;
  customerId: string;
  customerName: string;
  dueDate: string;
  daysOverdue: number;
  overdueAmount: string; // minor units
};

export type AgingDrillThroughPage = {
  items: AgingDrillThroughRow[];
  total: number;
  page: number;
  pageSize: number;
};
