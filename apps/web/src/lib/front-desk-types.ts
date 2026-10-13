import type { FrontDeskWindowInput, ReceivableTypeInput } from '@alacak-takip/shared';

// Mirrors packages/api/src/repositories/sql/frontDesk.repository.ts and
// services/frontDesk.service.ts. Money: kuruş strings. Dates: "YYYY-MM-DD".
export type FrontDeskList = 'expected' | 'collected' | 'missed';
export type FrontDeskWindow = FrontDeskWindowInput;

export type FrontDeskInstallment = {
  installmentId: string;
  fileId: string;
  fileNo: string;
  fileType: ReceivableTypeInput; // Tedavi / Ortodonti
  customerId: string;
  customerName: string;
  seq: number;
  dueDate: string;
  daysOverdue: number;
  currency: string;
  amount: string;
  paidAmount: string;
  remainingAmount: string;
};

export type FrontDeskCollection = {
  collectionId: string;
  receiptNo: string;
  fileId: string;
  fileNo: string;
  fileType: ReceivableTypeInput; // Tedavi / Ortodonti
  customerId: string;
  customerName: string;
  paidAt: string;
  method: string;
  isDownPayment: boolean;
  currency: string;
  amount: string;
  postedById: string;
  postedByName: string | null;
};

export type FrontDeskPage<T> = {
  items: T[];
  total: number;
  totalAmount: string;
  page: number;
  pageSize: number;
  window: { from: string; to: string } | null;
};
