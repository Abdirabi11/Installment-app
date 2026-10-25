





export type StatementEntryType =
  | 'DEBT'
  | 'COLLECTION'
  | 'REFUND'
  | 'WRITE_OFF'
  | 'DISCOUNT'
  | 'ADVANCE_IN'
  | 'ADVANCE_APPLIED'
  | 'REVERSAL';

export type StatementLine = {
  id: string;
  entryDate: string;
  entryType: StatementEntryType;
  description: string;
  debit: string;
  credit: string;
  runningBalance: string;
  fileId: string | null;
  sourceType: string;
  sourceId: string;
  reversesId: string | null;
};

export type StatementResult = {
  customerId: string;
  fileId: string | null;
  lines: StatementLine[];
};
